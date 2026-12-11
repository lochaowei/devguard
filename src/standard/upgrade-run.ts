import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToolHint } from "../distribution.ts";
import { FIX_LAYERS, runCheck, type CheckOptions, type CheckResult } from "../check.ts";
import { parseDeclaration } from "../declaration/parse.ts";
import { normalizeDir } from "../declaration/path.ts";
import { unwrap, type EffectiveItem, type ResolvedComponent } from "../declaration/resolve.ts";
import { DECLARATION_FILE, type Declaration, type RawOverride } from "../declaration/types.ts";
import { writesItself } from "../fix/category.ts";
import {
  applyPlan,
  hasBlockedWrites,
  planChanges,
  renderPlan,
  withoutBlockedWrites,
  type ChangePlan,
} from "../fix/plan.ts";
import type { KeyPath, Repair } from "../fix/repair.ts";
import { createDeclarationLayer, readDeclaration } from "../layers/declaration.ts";
import { rangeInForce } from "../layers/tool-versions.ts";
import { rangeApplies } from "../settings/type-checkers.ts";
import type { Finding } from "../report/finding.ts";
import {
  PYTHON_MANAGERS,
  pythonManager,
  unsupportedPythonLock,
  type FileExists,
  type PythonManager,
} from "../tools/python-manager.ts";
import { createToolRunner, type PackageRequest, type ToolRunner } from "../tools/runner.ts";
import { pinnedVersions, type Pinned } from "../versions/pinned.ts";
import { inRange, parseRange } from "../versions/range.ts";
import { BUNDLED_STANDARDS, findStandard, parseStandardId } from "./registry.ts";
import { isRetiredValue } from "./retired.ts";
import { LANGUAGE_LABEL, type ItemDef, type Language, type Standard } from "./types.ts";
import { diffStandards, upgradeTargets, type ItemChange } from "./upgrade.ts";
import { previewCodeErrors, type CodePreview } from "./upgrade-code.ts";
import { repoReaderSync } from "../shared/fs.ts";

export interface UpgradeOptions extends CheckOptions {
  /** `devguard standard upgrade [目標版本]`; defaults to the newest bundled version of the declared standard. */
  target?: string;
  /** `--apply`: write the changes and run the commands. Otherwise only preview. */
  apply: boolean;
  /** `--code`: also preview the code errors the target adds, against the violation baseline (SPEC §5.5). */
  code?: boolean;
  write: (text: string) => void;
  /** The standard versions this CLI bundles; tests inject their own. */
  bundled?: readonly Standard[];
}

/** An override that the target makes pointless: equal to the new default, or of an item the target dropped. */
export interface RedundantOverride {
  component: string;
  key: string;
  /** `retired`: it sets a value no standard offers any more (`RETIRED_VALUES`), which already counts as the default. */
  why: "same" | "removed" | "retired";
  path: KeyPath;
}

/** A locked tool version outside the target's range, or a PATH tool whose range changed. */
export interface ToolChange {
  component: string;
  language: Language;
  dir: string;
  name: string;
  range: string;
  version?: string;
  file?: string;
}

/** A package-manager command: run on --apply, or only printed (`request` absent). */
export interface PlannedCommand {
  display: string;
  request?: PackageRequest;
}

export interface UpgradePlan {
  from: string;
  to: string;
  items: ItemChange[];
  redundant: RedundantOverride[];
  /** Errors and deviations the project would have under the target that it does not have now. */
  newFindings: Finding[];
  tools: ToolChange[];
  commands: PlannedCommand[];
  changes: ChangePlan;
  /** Only with `--code`. */
  codeErrors?: CodePreview;
}

/** Why there is nothing to plan: `code` 0 when already up to date, 2 when the upgrade cannot be planned. */
export interface NoUpgrade {
  code: 0 | 2;
  message: string;
}

const fmt = (v: unknown): string => (Array.isArray(v) ? `[${v.map(fmt).join(", ")}]` : JSON.stringify(v));

const scopeLabel = (scope: ItemChange["scope"]) => (scope === "global" ? "整體" : LANGUAGE_LABEL[scope]);

const findingKey = (f: Finding) => [f.level, f.rule, f.component, f.file, f.message].join("|");

interface Target {
  declaration: Declaration;
  from?: Standard;
  to: Standard;
}

async function readCurrent(cwd: string): Promise<Declaration | NoUpgrade> {
  const text = await readDeclaration(cwd);
  if (text === undefined) return { code: 2, message: `找不到 ${DECLARATION_FILE}，無法升級標準\n` };
  const { declaration } = parseDeclaration(text, DECLARATION_FILE);
  return declaration ?? { code: 2, message: `${DECLARATION_FILE} 無法解析，請先執行 devguard check\n` };
}

const sameName = (a: string, b: string): boolean => parseStandardId(a)?.name === parseStandardId(b)?.name;

async function chooseTarget(options: UpgradeOptions, bundled: readonly Standard[]): Promise<Target | NoUpgrade> {
  const declaration = await readCurrent(options.cwd);
  if ("code" in declaration) return declaration;
  const current = declaration.standard;
  const targets = upgradeTargets(current, bundled);
  const wanted = options.target ?? targets[0]?.id;
  if (wanted === undefined) return { code: 0, message: `已經是這個 devguard 內建的最新標準 ${current}\n` };
  const found = findStandard(wanted, bundled);
  if (!found.ok) return { code: 2, message: `這個 devguard 沒有內建「${wanted}」\n` };
  if (!targets.includes(found.standard)) {
    if (sameName(wanted, current)) return { code: 0, message: `已經是 ${current}，不需要升級到 ${wanted}\n` };
    const can = targets.length === 0 ? "" : `；可以升級到 ${targets.map((s) => s.id).join("、")}`;
    return { code: 2, message: `無法從 ${current} 升級到 ${wanted}${can}\n` };
  }
  const lookup = findStandard(current, bundled);
  return { declaration, from: lookup.ok ? lookup.standard : undefined, to: found.standard };
}

function sameComponent(r: ResolvedComponent) {
  return (c: { path: string; language: string }) => normalizeDir(c.path) === r.dir && c.language === r.language;
}

function redundantIn(
  overrides: readonly RawOverride[],
  defs: Readonly<Record<string, ItemDef>>,
  before: Record<string, EffectiveItem> | undefined,
  after: Record<string, EffectiveItem> | undefined,
): { key: string; why: RedundantOverride["why"] }[] {
  return overrides.flatMap(({ key, raw }): { key: string; why: RedundantOverride["why"] }[] => {
    if (!defs[key]) return [{ key, why: "removed" }];
    // The resolver ignores such an override (the default stays in force), so deleting it is the rewrite to the default.
    if (isRetiredValue(key, unwrap(raw).value)) return [{ key, why: "retired" }];
    const became = after?.[key]?.status === "same" && before?.[key]?.status !== "same";
    return became ? [{ key, why: "same" }] : [];
  });
}

/**
 * Where each redundant override is deleted: its own key, or the whole block (`block`) when none of the block's
 * `total` overrides is left, so no empty `overrides:` or `mirrors:` stays behind.
 */
function deletionPaths(
  gone: readonly { key: string; why: RedundantOverride["why"] }[],
  total: number,
  block: KeyPath,
  key: (k: string) => string,
): { key: string; why: RedundantOverride["why"]; path: KeyPath }[] {
  return gone.map((r) => ({ ...r, path: gone.length === total ? block : [...block, key(r.key)] }));
}

function redundantOverrides(t: Target, before: CheckResult, after: CheckResult): RedundantOverride[] {
  const found: RedundantOverride[] = [];
  const components = after.resolution?.components ?? [];
  t.declaration.components.forEach((declared, i) => {
    const now = components.find((r) => sameComponent(r)(declared));
    if (!now) return;
    const was = before.resolution?.components.find((r) => sameComponent(r)(declared));
    const gone = redundantIn(declared.overrides, t.to.languages[now.language], was?.effective, now.effective);
    for (const r of deletionPaths(gone, declared.overrides.length, ["components", i, "overrides"], (k) => k))
      found.push({ component: now.name, ...r });
  });
  const { globalOverrides } = t.declaration;
  const global = redundantIn(globalOverrides, t.to.global, before.resolution?.global, after.resolution?.global);
  const mirrorKey = (k: string) => k.replace(/^mirrors\./, "");
  for (const r of deletionPaths(global, globalOverrides.length, ["mirrors"], mirrorKey))
    found.push({ component: "整體", ...r });
  return found;
}

/** The paths to delete, each once: a whole block is named by every override in it. */
function uniquePaths(redundant: readonly RedundantOverride[]): KeyPath[] {
  const seen = new Map(redundant.map((r) => [JSON.stringify(r.path), r.path]));
  return [...seen.values()];
}

/** One versionRange item of one component: what has to change for it. */
function toolChangesOf(
  c: ResolvedComponent,
  key: string,
  item: ItemDef,
  from: Standard | undefined,
  pinned: Pinned | undefined,
): ToolChange[] {
  const range = rangeInForce(item, c.effective[key]);
  const at = { component: c.name, language: c.language, dir: c.dir, range };
  if (item.onPath) {
    const changed = from?.languages[c.language][key]?.value !== item.value;
    return changed ? [{ ...at, name: key.replace(/^tools\./, "") }] : [];
  }
  return (item.pinnedAs ?? []).flatMap((name) => {
    const version = pinned?.versions.get(name);
    return version === undefined || inRange(version, range) ? [] : [{ ...at, name, version, file: pinned?.file }];
  });
}

function toolChanges(cwd: string, t: Target, after: CheckResult): ToolChange[] {
  return (after.resolution?.components ?? []).flatMap((c) => {
    const pinned = pinnedVersions(c.language, c.dir, repoReaderSync(cwd));
    const defs = t.to.languages[c.language];
    return Object.entries(defs)
      .filter(([key, item]) => item.kind === "versionRange" && rangeApplies(key, c, defs))
      .flatMap(([key, item]) => toolChangesOf(c, key, item, t.from, pinned));
  });
}

type Managed = "python" | "typescript" | "go";

/** The package manager `standard upgrade` runs: the language's own, with Python's chosen per component. */
type Manager = PythonManager | "npm" | "go";

/** A Go module version needs all three parts: [0, 10] → "0.10.0". */
const semver = (parts: readonly number[]) => [0, 1, 2].map((i) => parts[i] ?? 0).join(".");

/** A PEP 508 requirement, e.g. `ruff>=0.18,<0.19`: what both uv and Poetry 2 take for a range. */
const pep508 = (c: ToolChange) => `${c.name}${c.range}`;

/** An argument with shell metacharacters in double quotes, so the printed command can be pasted into a shell. */
const quoted = (arg: string) => (/[<>,\s]/.test(arg) ? `"${arg}"` : arg);

interface ManagerDef {
  command: readonly string[];
  spec(c: ToolChange): string;
  /** Quote the printed arguments (`quoted`). */
  quote?: true;
}

function pythonDef(name: PythonManager): ManagerDef {
  const { program, addDev } = PYTHON_MANAGERS[name];
  return { command: [program, ...addDev], spec: pep508, quote: true };
}

/** How each package manager installs a version in a range. */
const MANAGERS: Readonly<Record<Manager, ManagerDef>> = {
  uv: pythonDef("uv"),
  poetry: pythonDef("poetry"),
  npm: {
    command: ["npm", "install", "--save-dev"],
    spec: (c) => `${c.name}@${c.range.replaceAll(",", " ")}`,
  },
  go: {
    command: ["go", "get", "-tool"],
    // go get takes one version, not a range: the range's lower bound.
    spec: (c) => `${c.name}@v${semver(parseRange(c.range)?.lower?.version ?? [])}`,
  },
};

/** Changes no package manager can make: PATH tools and Java build files. */
function manualCommand(change: ToolChange): PlannedCommand {
  const how =
    change.version === undefined
      ? pathToolHint(change.name, change.range)
      : `請在 ${change.file ?? "建置檔"} 把 ${change.name} 改成 ${change.range} 內的版本`;
  return { display: `${how}（請自行執行）` };
}

/** A Python tool in a project of a package manager devguard does not support: the user installs it themselves. */
function unsupportedPythonCommand(group: readonly ToolChange[], lock: string): PlannedCommand {
  const dir = group[0]?.dir ?? "";
  const specs = group.map(pep508).join(" ");
  const where = dir === "" ? "" : `在 ${dir} `;
  return {
    display: `${where}請用專案自己的套件管理工具安裝 ${specs}（找到 ${lock}，devguard 只支援 uv 與 Poetry；請自行執行）`,
  };
}

/** The command as printed: run from the component's directory. */
function displayOf(manager: ManagerDef, request: PackageRequest): string {
  const where = request.dir === "" ? "" : `cd ${request.dir.replace(/\/$/, "")} && `;
  const shown = [manager.command[0] ?? "", ...request.args].map((a) => (manager.quote ? quoted(a) : a)).join(" ");
  return `${where}${shown}`;
}

/** `exists` tells uv from Poetry by the component's lockfiles. */
function managerCommand(group: readonly ToolChange[], language: Managed, exists: FileExists) {
  const dir = group[0]?.dir ?? "";
  const python = language === "python" ? pythonManager(dir, exists) : undefined;
  const manager = MANAGERS[python ?? (language === "typescript" ? "npm" : "go")];
  const args = [...manager.command.slice(1), ...group.map((c) => manager.spec(c))];
  const request: PackageRequest = { language, ...(python ? { manager: python } : {}), dir, args };
  return { display: displayOf(manager, request), request };
}

const isManaged = (c: ToolChange): c is ToolChange & { language: Managed } =>
  c.version !== undefined && c.language !== "java";

function commandsFor(changes: readonly ToolChange[], exists: FileExists): PlannedCommand[] {
  const groups = new Map<string, (ToolChange & { language: Managed })[]>();
  for (const change of changes.filter(isManaged)) {
    const id = `${change.language}|${change.dir}`;
    groups.set(id, [...(groups.get(id) ?? []), change]);
  }
  const managed = [...groups.values()].flatMap((group) => {
    const first = group[0];
    if (!first) return [];
    const lock = first.language === "python" ? unsupportedPythonLock(first.dir, exists) : undefined;
    return [lock ? unsupportedPythonCommand(group, lock) : managerCommand(group, first.language, exists)];
  });
  return [...managed, ...changes.filter((c) => !isManaged(c)).map(manualCommand)];
}

/**
 * Plans `devguard standard upgrade` (SPEC §5.5): resolves the declaration and the config checks against the current
 * and the target standard, and from the difference derives what to show and what `--apply` would do.
 */
export async function planStandardUpgrade(options: UpgradeOptions): Promise<UpgradePlan | NoUpgrade> {
  const bundled = options.bundled ?? BUNDLED_STANDARDS;
  const t = await chooseTarget(options, bundled);
  if ("code" in t) return t;
  const settings = FIX_LAYERS.filter((l) => l.id !== "declaration");
  const check = { cwd: options.cwd, today: options.today, tools: options.tools, listFiles: options.listFiles };
  const before = await runCheck(check, [createDeclarationLayer({ bundled }), ...settings]);
  const after = await runCheck(check, [createDeclarationLayer({ bundled, standard: t.to.id }), ...settings]);

  const known = new Set(before.findings.map(findingKey));
  const newFindings = after.findings.filter(
    (f) =>
      (f.level === "error" || f.level === "deviation") && !f.rule.startsWith("standard/") && !known.has(findingKey(f)),
  );
  const redundant = redundantOverrides(t, before, after);
  const declarationEdits: Repair[] = [
    { op: "set", file: DECLARATION_FILE, path: ["standard"], value: t.to.id },
    ...uniquePaths(redundant).map((path): Repair => ({ op: "delete", file: DECLARATION_FILE, path })),
  ];
  const configRepairs = after.findings.flatMap((f) => f.repairs ?? []);
  const tools = toolChanges(options.cwd, t, after);
  const languages = (after.resolution?.components ?? []).map((c) => c.language);
  return {
    from: t.declaration.standard,
    to: t.to.id,
    items: t.from ? diffStandards(t.from, t.to, languages) : [],
    redundant,
    newFindings,
    tools,
    commands: commandsFor(tools, (file) => existsSync(join(options.cwd, file))),
    changes: await withoutBlockedWrites(
      options.cwd,
      await planChanges(options.cwd, [...declarationEdits, ...configRepairs]),
    ),
    ...(options.code ? { codeErrors: await previewCodeErrors(check, before.resolution, after.resolution) } : {}),
  };
}

function section(title: string, lines: readonly string[], empty: string): string[] {
  return [title, ...(lines.length === 0 ? [`  ${empty}`] : lines.map((l) => `  ${l}`)), ""];
}

/** A choice's changed alternatives, e.g. `（可選值新增 "basedpyright"）`; "" when they did not change. */
function allowedNote(allowed: ItemChange["allowed"]): string {
  if (!allowed) return "";
  const list = (values: readonly string[]) => values.map((v) => fmt(v)).join("、");
  const parts = [
    ...(allowed.added.length > 0 ? [`新增 ${list(allowed.added)}`] : []),
    ...(allowed.removed.length > 0 ? [`移除 ${list(allowed.removed)}`] : []),
  ];
  return `（可選值${parts.join("；")}）`;
}

function itemLine(c: ItemChange): string {
  const value =
    c.before === undefined
      ? `（新增）${fmt(c.after)}`
      : c.after === undefined
        ? `${fmt(c.before)}（移除）`
        : JSON.stringify(c.before) === JSON.stringify(c.after)
          ? fmt(c.after)
          : `${fmt(c.before)} → ${fmt(c.after)}`;
  return `${scopeLabel(c.scope)}｜${c.label}：${value}${allowedNote(c.allowed)}`;
}

const LEVEL_LABEL: Partial<Record<Finding["level"], string>> = { error: "錯誤", deviation: "偏離" };

function findingLine(f: Finding): string {
  const fixed = (f.repairs ?? []).some(writesItself) ? "（--apply 會修正）" : "";
  return `${LEVEL_LABEL[f.level] ?? f.level}｜${f.component ? `${f.component}｜` : ""}${f.message}${fixed}`;
}

function toolLine(c: ToolChange): string {
  if (c.version === undefined) return `${c.component}｜${c.name} 的版本範圍改為 ${c.range}`;
  return `${c.component}｜${c.name} ${c.version} 不在新的版本範圍 ${c.range} 內（${c.file ?? ""}）`;
}

function codeLines(code: CodePreview): string[] {
  if (code.kind === "failed") return [`  無法比較：${code.reason}`];
  const note = code.baselineUnusable ? ["  （違規基線檔無法使用，全部算未涵蓋）"] : [];
  if (code.rules.length === 0) return ["  無", ...note];
  return [
    ...code.rules.map(
      (r) => `  ${r.rule}｜新增 ${String(r.added)} 筆（基線涵蓋 ${String(r.covered)}、未涵蓋 ${String(r.uncovered)}）`,
    ),
    ...note,
  ];
}

/** The closing hint when some added errors would fail after the upgrade. */
function baselineHint(code: CodePreview | undefined): string[] {
  const failing = code?.kind === "compared" && code.rules.some((r) => r.uncovered > 0);
  return failing ? ["升級後可執行 devguard baseline --reset，把這些違規納入基線。", ""] : [];
}

/** The preview of an upgrade plan. */
export function renderUpgrade(plan: UpgradePlan): string {
  const WHY = {
    same: "（與新預設相同）",
    removed: "（新標準已移除這個項目）",
    retired: "（寫的是已退役的值，改回預設值）",
  } as const;
  const redundant = plan.redundant.map((r) => `${r.component}｜${r.key}${WHY[r.why]}`);
  return [
    `標準升級預覽：${plan.from} → ${plan.to}`,
    "",
    ...section(
      "標準項目的差異：",
      plan.items.map(itemLine),
      plan.from === plan.to ? "無" : "沒有差異（或目前版本已不在 CLI 中，無法比較）",
    ),
    "對本專案的影響：",
    ...section("多餘的覆寫（--apply 會從宣告中刪除）：", redundant, "無"),
    ...section("新的錯誤或偏離：", plan.newFindings.map(findingLine), "無"),
    ...(plan.codeErrors ? ["升級後新增的程式碼錯誤（--code，不含測試）：", ...codeLines(plan.codeErrors), ""] : []),
    ...section("需要調整的工具版本：", plan.tools.map(toolLine), "無"),
    ...section(
      "需要執行的套件管理指令（--apply 會執行）：",
      plan.commands.map((c) => c.display),
      "無",
    ),
    "要修改的檔案：",
    renderPlan(plan.changes),
    ...baselineHint(plan.codeErrors),
  ].join("\n");
}

async function runCommands(tools: ToolRunner, commands: readonly PlannedCommand[], write: (t: string) => void) {
  for (const { request, display } of commands) {
    if (!request) continue;
    if (!tools.manage) throw new Error("這個工具執行器不支援套件管理指令");
    write(`執行：${display}\n`);
    const result = await tools.manage(request);
    if (result.code !== 0) throw new Error(`套件管理指令失敗：${display}\n${result.stderr}`);
  }
}

/**
 * `devguard standard upgrade [目標版本] [--apply]` (SPEC §5.5): previews by default; `--apply` writes the declaration
 * and config files, then runs the package-manager commands. Never asks: a preview with
 * changes pending exits 1, so CI can tell an upgrade is due (SPEC §11). Returns the exit code.
 */
export async function runStandardUpgrade(options: UpgradeOptions): Promise<number> {
  const plan = await planStandardUpgrade(options);
  if ("code" in plan) {
    options.write(plan.message);
    return plan.code;
  }
  options.write(renderUpgrade(plan));
  const blocked = hasBlockedWrites(plan.changes);
  if (plan.changes.writes.length === 0 && !plan.commands.some((c) => c.request)) return blocked ? 1 : 0;
  if (!options.apply) {
    options.write("只預覽，沒有套用。加上 --apply 才會套用。\n");
    return 1;
  }
  await applyPlan(options.cwd, plan.changes);
  await runCommands(options.tools ?? createToolRunner({ cwd: options.cwd }), plan.commands, options.write);
  options.write("已套用。\n");
  return blocked ? 1 : 0;
}
