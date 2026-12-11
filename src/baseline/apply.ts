import { join } from "node:path";
import { normalizePath } from "../declaration/path.ts";
import type { Finding } from "../report/finding.ts";
import { pathExists } from "../shared/fs.ts";
import { TOOL_MISSING_RULE } from "../tools/missing.ts";
import { BASELINE_FILE, readBaseline, type Entries } from "./file.ts";

export const BASELINE_INVALID_RULE = "baseline/invalid";
export const BASELINE_STALE_RULE = "baseline/stale";
const TOOL_FAILED_RULE = "code/tool-failed";

/**
 * Whether the baseline may record this finding (SPEC §7.5): an error of the code layer in a file. Formatting is left
 * out (`fix --code` repairs all of it), as is a tool that failed to run (not a violation).
 */
export function isBaselinable(f: Finding): f is Finding & { file: string } {
  return (
    f.layer === "code" &&
    f.level === "error" &&
    f.file !== undefined &&
    f.rule !== TOOL_FAILED_RULE &&
    !f.rule.endsWith("/format") &&
    f.rule !== "golangci-lint/fmt"
  );
}

/** A tool that did not run says nothing about the violations it would have found. */
export const toolDidNotRun = (findings: readonly Finding[]): boolean =>
  findings.some((f) => f.rule === TOOL_FAILED_RULE || f.rule === TOOL_MISSING_RULE);

/** Violations per file and rule among the findings the baseline may record. */
export function countViolations(findings: readonly Finding[]): Map<string, Map<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  for (const f of findings.filter(isBaselinable)) {
    const rules = counts.get(normalizePath(f.file)) ?? new Map<string, number>();
    rules.set(f.rule, (rules.get(f.rule) ?? 0) + 1);
    counts.set(normalizePath(f.file), rules);
  }
  return counts;
}

const countOf = (entries: Entries, file: string, rule: string) => entries.get(file)?.get(rule) ?? 0;

/** The findings with the baseline applied: recorded violations become hints, the rest stay errors. */
function mark(findings: readonly Finding[], baseline: Entries): Finding[] {
  const actual = countViolations(findings);
  return findings.map((f) => {
    if (!isBaselinable(f)) return f;
    const file = normalizePath(f.file);
    const recorded = countOf(baseline, file, f.rule);
    const now = countOf(actual, file, f.rule);
    if (now <= recorded) return { ...f, level: "hint", message: `（違規基線）${f.message}`, baselined: true };
    // Without line numbers there is no telling which ones are new, so every violation of the key is listed.
    return { ...f, message: `${f.message}（基線記錄 ${String(recorded)} 筆，目前 ${String(now)} 筆）` };
  });
}

/** A hint for each recorded violation that is gone or fewer now (SPEC §7.5); `devguard baseline` shrinks them. */
async function staleHints(cwd: string, findings: readonly Finding[], baseline: Entries): Promise<Finding[]> {
  const actual = countViolations(findings);
  const hints: Finding[] = [];
  for (const [file, rules] of baseline) {
    const gone = !(await pathExists(join(cwd, file)));
    for (const [rule, recorded] of rules) {
      const now = countOf(actual, file, rule);
      if (now >= recorded) continue;
      const what = gone
        ? `${file} 已不存在`
        : `${file} 的 ${rule} 基線記錄 ${String(recorded)} 筆，目前 ${String(now)} 筆`;
      hints.push({
        level: "hint",
        layer: "config",
        rule: BASELINE_STALE_RULE,
        message: `${what}，基線可以縮減`,
        file: BASELINE_FILE,
        fix: "devguard baseline",
        fixable: false,
      });
    }
  }
  return hints;
}

export interface BaselineScope {
  cwd: string;
  /**
   * The check covered the whole repo and every category. Only then can a recorded violation that did not show up be
   * called gone, so only then are `baseline/stale` hints given (SPEC §7.5).
   */
  complete: boolean;
}

/**
 * Applies `.devguard-baseline.json` to the code findings of a check (SPEC §7.5). Findings are matched by file and
 * rule: while the count stays within what the baseline recorded they are hints; beyond it every one of that file and
 * rule stays an error. An unusable baseline file is an error of its own and changes nothing else.
 */
export async function applyBaseline(findings: Finding[], scope: BaselineScope): Promise<Finding[]> {
  const read = await readBaseline(scope.cwd);
  if (read.kind === "none") return findings;
  if (read.kind === "invalid") {
    const invalid: Finding = {
      level: "error",
      layer: "config",
      rule: BASELINE_INVALID_RULE,
      message: `${BASELINE_FILE} 無法使用：${read.reason}`,
      file: BASELINE_FILE,
      fix: "修正檔案內容，或執行 devguard baseline --reset 重新產生",
      fixable: false,
    };
    return [...findings, invalid];
  }
  const marked = mark(findings, read.entries);
  // A tool that did not run leaves its violations unreported: they are not gone.
  if (!scope.complete || toolDidNotRun(findings)) return marked;
  return [...marked, ...(await staleHints(scope.cwd, findings, read.entries))];
}
