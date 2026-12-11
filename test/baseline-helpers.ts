import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";
import { BASELINE_FILE } from "../src/baseline/file.ts";
import type { Interaction } from "../src/fix/interaction.ts";
import { runCli } from "../src/main.ts";
import type { Finding } from "../src/report/finding.ts";
import type { ToolRequest, ToolResult, ToolRunner } from "../src/tools/runner.ts";
import { TODAY } from "./helpers.ts";

const dirs: string[] = [];
/** Removes the projects `project()` made; call once at the top of a test file. */
export function cleanUpProjects(): void {
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
}

export const DECLARATION = "standard: team@1.0.0\ncomponents:\n  - path: ./\n    language: python\n";

/** The settings files `devguard fix` writes for a Python component, so that a whole check reports no setup problem. */
const PYTHON_SETTINGS: Record<string, string> = {
  "pyproject.toml": `[tool.ruff]
line-length = 120
target-version = "py311"

[tool.ruff.lint]
select = [ "E", "W", "F", "I", "B", "UP", "C90", "SIM", "N", "S", "TID" ]

[tool.ruff.lint.mccabe]
max-complexity = 10

[tool.ruff.lint.per-file-ignores]
"**/tests/**" = [ "S101" ]
"**/test_*.py" = [ "S101" ]

[tool.mypy]
strict = true
python_version = "3.11"

[tool.coverage.run]
branch = true
`,
  ".gitattributes": "* text=auto eol=lf\n",
  "uv.lock": "",
};

/**
 * A project directory holding the files, with the declaration of one Python component unless given, and that
 * component's settings files.
 */
export function project(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "devguard-baseline-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries({ ".devguard.yaml": DECLARATION, ...PYTHON_SETTINGS, ...files })) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

export const baselineText = (dir: string): string => readFileSync(join(dir, BASELINE_FILE), "utf8");

export const baselineJson = (entries: Record<string, Record<string, number>>, createdBy = "devguard 0.0.1"): string =>
  JSON.stringify({ version: 1, createdBy, entries }, null, 2) + "\n";

/** What the fake Ruff reports: rule codes per repo-relative file, plus the files its formatter would change. */
export interface Violations {
  lint?: Record<string, string[]>;
  format?: string[];
  /** Ruff exits with a crash instead of a report. */
  crash?: boolean;
}

/**
 * A fake Python toolchain. `ruff check` reports the codes in `violations.lint` for the files it is given (every file
 * when it is given none); `ruff format --diff` reports the files in `violations.format`. Others pass. Records requests.
 */
export function fakeRuff(dir: string, violations: () => Violations) {
  const calls: ToolRequest[] = [];
  const check = (args: readonly string[], v: Violations): ToolResult => {
    const named = args.filter((a) => a.endsWith(".py"));
    const reported = Object.entries(v.lint ?? {}).filter(([file]) => named.length === 0 || named.includes(file));
    const diagnostics = reported.flatMap(([file, codes]) =>
      codes.map((code) => ({ code, message: `${code} found`, filename: join(dir, file), location: { row: 1 } })),
    );
    return { code: diagnostics.length > 0 ? 1 : 0, stdout: JSON.stringify(diagnostics), stderr: "" };
  };
  const formatDiff = (v: Violations): ToolResult => {
    const diff = (v.format ?? []).map((f) => `--- ${f}\n+++ ${f}\n@@ -1,1 +1,1 @@\n-a\n+b\n`).join("");
    return { code: diff === "" ? 0 : 1, stdout: diff, stderr: "" };
  };
  const tools: ToolRunner = {
    run(req) {
      calls.push(req);
      const args = req.args ?? [];
      const v = violations();
      if (req.tool !== "ruff") return Promise.resolve({ code: 0, stdout: "", stderr: "" });
      if (v.crash) return Promise.resolve({ code: 2, stdout: "", stderr: "ruff exploded" });
      if (args[0] === "check") return Promise.resolve(check(args, v));
      if (args[0] === "format" && args.includes("--diff")) return Promise.resolve(formatDiff(v));
      return Promise.resolve({ code: 0, stdout: req.stdin ?? "", stderr: "" });
    },
  };
  return { tools, calls };
}

/** An interaction that never asks: `yes` applies, otherwise it is a non-interactive run (SPEC §9.3). */
export function quietInteraction(output: string[]): (yes: boolean) => Interaction {
  return (yes) => ({ yes, interactive: false, write: (t) => output.push(t), confirm: () => Promise.resolve(false) });
}

/** Runs the CLI in-process against `dir`. */
export async function cli(dir: string, args: string[], tools: ToolRunner) {
  let out = "";
  let err = "";
  const asked: string[] = [];
  const code = await runCli(args, {
    cwd: dir,
    today: TODAY,
    tools,
    stdout: (t) => (out += t),
    stderr: (t) => (err += t),
    stdin: () => Promise.resolve(""),
    interaction: quietInteraction(asked),
  });
  return { code, out: out + asked.join(""), err };
}

/** A code finding as a checker reports it. */
export function finding(file: string | undefined, rule: string, over: Partial<Finding> = {}): Finding {
  return {
    level: "error",
    layer: "code",
    rule,
    message: `${rule} problem`,
    ...(file === undefined ? {} : { file }),
    ...over,
  };
}
