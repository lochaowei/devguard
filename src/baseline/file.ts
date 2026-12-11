import { join } from "node:path";
import { normalizePath } from "../declaration/path.ts";
import { isFile, readIfExists } from "../shared/fs.ts";
import { isRecord } from "../shared/guards.ts";

/** The violation baseline, at the repo root; committed (SPEC §7.5). */
export const BASELINE_FILE = ".devguard-baseline.json";

/** Violations per repo-relative file (`/`-separated) and rule. Every count is at least 1. */
export type Entries = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** What reading the baseline found: nothing, a valid baseline, or a file that cannot be used. */
export type BaselineRead =
  | { kind: "none" }
  | { kind: "invalid"; reason: string }
  | { kind: "ok"; entries: Entries; createdBy: string | undefined; text: string };

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The file's text: sorted by path and rule, two-space indent, no timestamp, so an unchanged baseline never shows in a diff. */
export function serializeBaseline(entries: Entries, createdBy: string): string {
  const sorted = [...entries]
    .filter(([, rules]) => rules.size > 0)
    .sort(([a], [b]) => compare(a, b))
    .map(([file, rules]) => [file, Object.fromEntries([...rules].sort(([a], [b]) => compare(a, b)))] as const);
  return JSON.stringify({ version: 1, createdBy, entries: Object.fromEntries(sorted) }, null, 2) + "\n";
}

/** Adds one file's `{ rule: count }` into `own`; the problem, if a count is not a positive integer. */
function addRules(own: Map<string, number>, rawFile: string, rules: Record<string, unknown>): string | undefined {
  for (const [rule, count] of Object.entries(rules)) {
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1) {
      return `「${rawFile}」的「${rule}」數量必須是正整數`;
    }
    own.set(rule, (own.get(rule) ?? 0) + count);
  }
  return undefined;
}

function parseEntries(value: unknown): Entries | string {
  if (!isRecord(value)) return "entries 必須是物件";
  const entries = new Map<string, Map<string, number>>();
  for (const [rawFile, rules] of Object.entries(value)) {
    // A Windows `\` path means the same file: merged, counts added.
    const file = normalizePath(rawFile);
    if (file === "") return `entries 有空的檔案路徑「${rawFile}」`;
    if (!isRecord(rules)) return `「${rawFile}」的內容必須是 { rule: 數量 }`;
    const own = entries.get(file) ?? new Map<string, number>();
    const problem = addRules(own, rawFile, rules);
    if (problem !== undefined) return problem;
    entries.set(file, own);
  }
  return entries;
}

/** Parses the baseline's text: version 1 with `entries`. The reason is in Traditional Chinese, for the finding. */
export function parseBaseline(text: string): BaselineRead {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: "invalid", reason: "不是有效的 JSON" };
  }
  if (!isRecord(json)) return { kind: "invalid", reason: "最外層必須是物件" };
  if (json.version !== 1) return { kind: "invalid", reason: `不支援的 version（${JSON.stringify(json.version)}）` };
  const entries = parseEntries(json.entries);
  if (typeof entries === "string") return { kind: "invalid", reason: entries };
  const createdBy = typeof json.createdBy === "string" ? json.createdBy : undefined;
  return { kind: "ok", entries, createdBy, text };
}

export async function readBaseline(cwd: string): Promise<BaselineRead> {
  const path = join(cwd, BASELINE_FILE);
  // A directory with that name is not a baseline: reported as invalid rather than as an I/O failure.
  const text = (await isFile(path)) ? await readIfExists(path) : undefined;
  return text === undefined ? { kind: "none" } : parseBaseline(text);
}
