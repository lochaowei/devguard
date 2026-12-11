import { countViolations, toolDidNotRun } from "../baseline/apply.ts";
import { readBaseline, type Entries } from "../baseline/file.ts";
import { layerContext, type CheckOptions } from "../check.ts";
import type { Resolution } from "../declaration/resolve.ts";
import { checkTargets, codeCheckContext, codeTargets } from "../layers/code.ts";
import type { Finding } from "../report/finding.ts";

/** The code errors of one rule that the target standard adds, and how the violation baseline treats them. */
export interface RuleChange {
  rule: string;
  /** Violations beyond what the current standard already reports. */
  added: number;
  /** Of those, in a file and rule whose baseline count still holds after the upgrade: they stay hints. */
  covered: number;
  /** The rest: the key goes over its baseline count (or has none), so every violation of it fails. */
  uncovered: number;
}

/** What `standard upgrade --code` found (SPEC §5.5): the comparison, or why none could be made. */
export type CodePreview =
  { kind: "compared"; rules: RuleChange[]; baselineUnusable: boolean } | { kind: "failed"; reason: string };

const EMPTY: Entries = new Map();

/** The code findings of the whole repo with `resolution` in force, before any baseline is applied. */
async function codeFindings(check: CheckOptions, resolution: Resolution): Promise<Finding[]> {
  const ctx = layerContext(check);
  ctx.resolution = resolution;
  return checkTargets(await codeTargets(ctx), codeCheckContext(ctx));
}

const countOf = (entries: Entries, file: string, rule: string) => entries.get(file)?.get(rule) ?? 0;

/** Per rule: the violations the target adds, split by whether the baseline keeps covering their file and rule. */
export function compareViolations(before: Entries, after: Entries, baseline: Entries): RuleChange[] {
  const byRule = new Map<string, RuleChange>();
  for (const [file, rules] of after) {
    for (const [rule, now] of rules) {
      const added = now - countOf(before, file, rule);
      if (added <= 0) continue;
      const change = byRule.get(rule) ?? { rule, added: 0, covered: 0, uncovered: 0 };
      change.added += added;
      // The baseline covers a key only while its count is within the recorded one (SPEC §7.5).
      if (now <= countOf(baseline, file, rule)) change.covered += added;
      else change.uncovered += added;
      byRule.set(rule, change);
    }
  }
  return [...byRule.values()].sort((a, b) => (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0));
}

/** Why a code check cannot stand for the project: a tool that did not run found nothing, so nothing can be compared. */
function failureOf(side: string, findings: readonly Finding[]): string | undefined {
  if (!toolDidNotRun(findings)) return undefined;
  const failed = findings.filter((f) => f.rule === "code/tool-failed" || f.rule === "environment/tool-missing");
  return `${side}的程式碼檢查沒有成功執行：${failed.map((f) => f.message).join("；")}`;
}

/**
 * The code errors the target standard adds to the project: the code check under the current and under the target
 * resolution, compared per file and rule, and the added ones split by the violation baseline (SPEC §5.5, §7.5).
 * No tests run. Nothing is written.
 */
export async function previewCodeErrors(
  check: CheckOptions,
  before: Resolution | undefined,
  after: Resolution | undefined,
): Promise<CodePreview> {
  if (before === undefined || after === undefined) {
    return { kind: "failed", reason: "宣告無法解析，沒有執行程式碼檢查" };
  }
  const was = await codeFindings(check, before);
  const now = await codeFindings(check, after);
  const reason = failureOf("目前標準", was) ?? failureOf("目標標準", now);
  if (reason !== undefined) return { kind: "failed", reason };
  const read = await readBaseline(check.cwd);
  const baseline = read.kind === "ok" ? read.entries : EMPTY;
  return {
    kind: "compared",
    rules: compareViolations(countViolations(was), countViolations(now), baseline),
    baselineUnusable: read.kind === "invalid",
  };
}
