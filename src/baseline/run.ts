import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { layerContext, type CheckOptions } from "../check.ts";
import { previewThenApply, type Interaction } from "../fix/interaction.ts";
import { checkTargets, codeCheckContext, codeTargets } from "../layers/code.ts";
import { declarationLayer } from "../layers/declaration.ts";
import type { Finding } from "../report/finding.ts";
import { renderText } from "../report/render.ts";
import { countViolations, toolDidNotRun } from "./apply.ts";
import { BASELINE_FILE, readBaseline, serializeBaseline, type BaselineRead, type Entries } from "./file.ts";

export interface BaselineOptions extends CheckOptions {
  io: Interaction;
  /** `--reset`: write the whole baseline again, new violations included. */
  reset: boolean;
  /** Recorded in a new baseline's `createdBy`, as `devguard <version>`. */
  version: string;
}

const EMPTY: Entries = new Map();

/** The recorded counts lowered to what is still there; a key that is gone is dropped, a new violation is not added. */
export function shrink(recorded: Entries, actual: Entries): Map<string, Map<string, number>> {
  const next = new Map<string, Map<string, number>>();
  for (const [file, rules] of recorded) {
    const kept = new Map<string, number>();
    for (const [rule, count] of rules) {
      const now = Math.min(count, actual.get(file)?.get(rule) ?? 0);
      if (now > 0) kept.set(rule, now);
    }
    if (kept.size > 0) next.set(file, kept);
  }
  return next;
}

/** `+` a new key, `-` fewer or gone, `~` more (only `--reset` raises a count). */
function changeMark(was: number, now: number): string {
  if (was === 0) return "+";
  return now > was ? "~" : "-";
}

const keysOf = (...maps: (ReadonlyMap<string, unknown> | undefined)[]) =>
  [...new Set(maps.flatMap((m) => [...(m?.keys() ?? [])]))].sort();

/** One line per file and rule whose count differs. */
function describeChanges(before: Entries, after: Entries): string[] {
  return keysOf(before, after).flatMap((file) =>
    keysOf(before.get(file), after.get(file)).flatMap((rule) => {
      const was = before.get(file)?.get(rule) ?? 0;
      const now = after.get(file)?.get(rule) ?? 0;
      return was === now ? [] : [`  ${changeMark(was, now)} ${file}  ${rule}  ${String(was)} → ${String(now)}`];
    }),
  );
}

function preview(before: Entries | undefined, after: Entries, reset: boolean): string {
  const changes = describeChanges(before ?? EMPTY, after);
  const title = before === undefined ? "將建立" : reset ? "將重新產生" : "將縮減";
  return [`${title} ${BASELINE_FILE}：`, ...(changes.length === 0 ? ["  （只有格式整理）"] : changes), "", ""].join(
    "\n",
  );
}

/** The code findings of the whole repo, or the message saying why a baseline cannot be made from this run. */
async function currentFindings(options: BaselineOptions): Promise<Finding[] | string> {
  const ctx = layerContext(options);
  const declaration = await declarationLayer.run(ctx);
  ctx.resolution = declaration.resolution;
  if (ctx.resolution === undefined) {
    return `無法讀取宣告，沒有產生基線：\n${renderText({ components: [], findings: declaration.findings })}`;
  }
  const found = await checkTargets(await codeTargets(ctx), codeCheckContext(ctx));
  // A tool that did not run found nothing; recording or shrinking from that would erase real entries.
  if (!toolDidNotRun(found)) return found;
  return `有檢查工具沒有成功執行，沒有更新基線：\n${renderText({ components: [], findings: found })}`;
}

/** What the baseline file should hold: all current violations when new or reset, otherwise the recorded counts lowered. */
function nextEntries(read: BaselineRead, actual: Entries, reset: boolean): Entries {
  return read.kind === "ok" && !reset ? shrink(read.entries, actual) : actual;
}

/** Shrinking keeps the version that made the file, so a newer devguard alone does not change it. */
function createdBy(read: BaselineRead, reset: boolean, version: string): string {
  return read.kind === "ok" && !reset && read.createdBy !== undefined ? read.createdBy : `devguard ${version}`;
}

/**
 * `devguard baseline [--reset] [--yes]` (SPEC §7.5): without a baseline file, records the code violations the baseline
 * may hold; with one, only lowers its counts (a new violation is never added), and `--reset` writes it all again.
 * Previews first and applies under the shared interaction rules (SPEC §9.3). Returns the exit code.
 */
export async function runBaseline(options: BaselineOptions): Promise<0 | 1> {
  const { io, reset } = options;
  const found = await currentFindings(options);
  if (typeof found === "string") {
    io.write(found);
    return 1;
  }
  const read = await readBaseline(options.cwd);
  if (read.kind === "invalid" && !reset) {
    io.write(`${BASELINE_FILE} 無法使用：${read.reason}\n修正檔案內容，或執行 devguard baseline --reset 重新產生。\n`);
    return 1;
  }
  const next = nextEntries(read, countViolations(found), reset);
  if (read.kind === "none" && next.size === 0) {
    io.write("沒有可記錄的違規，不產生基線檔。\n");
    return 0;
  }
  const text = serializeBaseline(next, createdBy(read, reset, options.version));
  const recorded = read.kind === "ok" ? read.entries : undefined;
  const pending = read.kind !== "ok" || read.text !== text;
  return previewThenApply(io, {
    preview: pending ? preview(recorded, next, reset) : `${BASELINE_FILE} 已是最新。\n`,
    pending,
    apply: () => writeFile(join(options.cwd, BASELINE_FILE), text),
  });
}
