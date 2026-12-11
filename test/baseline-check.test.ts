import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASELINE_FILE } from "../src/baseline/file.ts";
import { runDoctor } from "../src/doctor.ts";
import { runCodeFix } from "../src/fix/code.ts";
import { HOOK_HANDLERS } from "../src/hooks/registry.ts";
import type { HookContext } from "../src/hooks/pre-commit.ts";
import {
  baselineJson,
  cleanUpProjects,
  cli,
  fakeRuff,
  project,
  quietInteraction,
  type Violations,
} from "./baseline-helpers.ts";
import { isolateGit } from "./git-isolation.ts";
import { TODAY } from "./helpers.ts";

// Real git runs in the staged test: keep it off any repo or config outside this file's temp directories.
isolateGit();
cleanUpProjects();

const FILES = { "a.py": "x\n", "b.py": "y\n" };
const BASELINE = baselineJson({ "a.py": { "ruff/F401": 2 }, "b.py": { "ruff/F841": 1 } });

/** A project with `FILES` and, unless `baseline` is null, a baseline file with that text. */
function setup(violations: Violations, baseline: string | null = BASELINE) {
  const dir = project({ ...FILES, ...(baseline === null ? {} : { [BASELINE_FILE]: baseline }) });
  const state = { current: violations };
  const { tools, calls } = fakeRuff(dir, () => state.current);
  return { dir, tools, calls, set: (v: Violations) => (state.current = v) };
}

interface JsonFinding {
  rule: string;
  level: string;
  message: string;
  file?: string;
  baselined?: boolean;
}

/** The findings of `--format json` output. */
const reportFindings = (out: string): JsonFinding[] => (JSON.parse(out) as { findings: JsonFinding[] }).findings;

const SAME = { lint: { "a.py": ["F401", "F401"], "b.py": ["F841"] } };

describe("check with a violation baseline (SPEC §7.5)", () => {
  it("passes when every violation is recorded, listing them as hints", async () => {
    const p = setup(SAME);
    const r = await cli(p.dir, ["check", "--verbose"], p.tools);
    expect(r.code).toBe(0);
    expect(r.out).toContain("（違規基線）F401 found");
    expect(r.out).toContain("0 個錯誤、0 個偏離、3 個提示");
  });

  it("collapses the baselined violations to a count without --verbose", async () => {
    const p = setup(SAME);
    const r = await cli(p.dir, ["check"], p.tools);
    expect(r.out).toContain("提示  共 3 項（加上 --verbose 顯示）");
    expect(r.out).not.toContain("F401 found");
  });

  it("is not made to fail by --strict: a baselined violation is a hint, not a deviation", async () => {
    const p = setup(SAME);
    expect((await cli(p.dir, ["check", "--strict"], p.tools)).code).toBe(0);
  });

  it("fails on one more violation of a recorded key, listing every violation of the key", async () => {
    const p = setup({ lint: { "a.py": ["F401", "F401", "F401"], "b.py": ["F841"] } });
    const r = await cli(p.dir, ["check", "--format", "json"], p.tools);
    expect(r.code).toBe(1);
    const found = reportFindings(r.out).filter((f) => f.file === "a.py");
    expect(found.map((f) => f.level)).toEqual(["error", "error", "error"]);
    expect(found[0]?.message).toContain("基線記錄 2 筆，目前 3 筆");
  });

  it("fails on a violation of a new rule or in a new file", async () => {
    const p = setup({ lint: { "a.py": ["F401", "F401", "E501"], "b.py": ["F841"] } });
    expect((await cli(p.dir, ["check"], p.tools)).code).toBe(1);
    const q = setup({ lint: { "a.py": ["F401", "F401"], "b.py": ["F841"], "c.py": ["F401"] } });
    expect((await cli(q.dir, ["check"], q.tools)).code).toBe(1);
  });

  it("fails on formatting even when the baseline file lists the rule", async () => {
    const p = setup({ ...SAME, format: ["a.py"] }, baselineJson({ "a.py": { "ruff/F401": 2, "ruff/format": 1 } }));
    const r = await cli(p.dir, ["check"], p.tools);
    expect(r.code).toBe(1);
    expect(r.out).toContain("ruff/format");
  });

  it("gives a baseline/stale hint for fixed violations on a complete check, without failing or writing", async () => {
    const p = setup({ lint: { "a.py": ["F401"] } });
    const r = await cli(p.dir, ["check", "--verbose"], p.tools);
    expect(r.code).toBe(0);
    expect(r.out).toContain("[baseline/stale]");
    expect(r.out).toContain("devguard baseline");
  });

  it("also gives it with --full, and on doctor", async () => {
    const p = setup({ lint: { "a.py": ["F401", "F401"] } });
    const full = await cli(p.dir, ["check", "--full", "--verbose"], p.tools);
    expect(full.out).toContain("b.py 的 ruff/F841 基線記錄 1 筆，目前 0 筆");
    const doctor = await runDoctor({ cwd: p.dir, today: TODAY, tools: p.tools });
    expect(doctor.findings.filter((f) => f.rule === "baseline/stale")).toHaveLength(1);
  });

  it("does not give it for a check of named files or one category", async () => {
    const p = setup({});
    const files = await cli(p.dir, ["check", "a.py", "--verbose"], p.tools);
    expect(files.out).not.toContain("baseline/stale");
    const only = await cli(p.dir, ["check", "--only", "lint", "--verbose"], p.tools);
    expect(only.out).not.toContain("baseline/stale");
  });

  it("compares only the named files: a violation outside them does not count, and one inside does", async () => {
    const p = setup({ lint: { "a.py": ["F401", "F401", "F401"], "b.py": ["F841", "F841"] } });
    const b = await cli(p.dir, ["check", "b.py", "--format", "json"], p.tools);
    expect(reportFindings(b.out).every((f) => f.file === "b.py")).toBe(true);
    const a = await cli(p.dir, ["check", "a.py"], p.tools);
    expect(a.code).toBe(1);
    // The same named files, within the recorded count, pass although b.py is over its count.
    const q = setup({ lint: { "a.py": ["F401", "F401"], "b.py": ["F841", "F841"] } });
    expect((await cli(q.dir, ["check", "a.py"], q.tools)).code).toBe(0);
    expect((await cli(q.dir, ["check", "b.py"], q.tools)).code).toBe(1);
  });

  it("reports baseline/invalid as an error and still runs the other checks, exit 1", async () => {
    const p = setup(SAME, "{oops");
    const r = await cli(p.dir, ["check"], p.tools);
    expect(r.code).toBe(1);
    expect(r.out).toContain("[baseline/invalid]");
    expect(r.out).toContain("F401 found");
    expect(p.calls.length).toBeGreaterThan(0);
  });

  it("checks as before when there is no baseline file", async () => {
    const p = setup(SAME, null);
    expect((await cli(p.dir, ["check"], p.tools)).code).toBe(1);
  });
});

describe("output formats with a violation baseline (SPEC §11)", () => {
  const MIXED = { lint: { "a.py": ["F401", "F401", "E501"], "b.py": ["F841"] } };

  it("json marks the findings the baseline records with baselined: true and no others", async () => {
    const p = setup(MIXED);
    const findings = reportFindings((await cli(p.dir, ["check", "--format", "json"], p.tools)).out);
    const byRule = (rule: string) => findings.filter((f) => f.rule === rule);
    expect(byRule("ruff/F401").map((f) => f.baselined)).toEqual([true, true]);
    expect(byRule("ruff/F841").map((f) => f.baselined)).toEqual([true]);
    expect(byRule("ruff/E501").map((f) => f.baselined)).toEqual([undefined]);
    expect(byRule("ruff/E501")[0]?.level).toBe("error");
  });

  it("sarif gives each result a baselineState: unchanged inside the baseline, new outside", async () => {
    const p = setup(MIXED);
    const sarif = JSON.parse((await cli(p.dir, ["check", "--format", "sarif"], p.tools)).out) as {
      runs: { results: { ruleId: string; baselineState: string; level: string }[] }[];
    };
    const results = sarif.runs[0]?.results ?? [];
    expect(results.map((r) => `${r.ruleId}:${r.baselineState}:${r.level}`).sort()).toEqual([
      "ruff/E501:new:error",
      "ruff/F401:unchanged:note",
      "ruff/F401:unchanged:note",
      "ruff/F841:unchanged:note",
    ]);
  });

  it("sarif has no baselineState when there is no baseline", async () => {
    const p = setup(MIXED, null);
    const out = (await cli(p.dir, ["check", "--format", "sarif"], p.tools)).out;
    expect(out).not.toContain("baselineState");
  });

  it("claude lists only the findings outside the baseline", async () => {
    const p = setup(MIXED);
    const out = (await cli(p.dir, ["check", "--format", "claude"], p.tools)).out;
    expect(out).toContain("E501");
    expect(out).not.toContain("F401");
    expect(out).not.toContain("F841");
    expect(out).toContain("1 個錯誤");
  });

  it("vscode reports a baselined finding as info", async () => {
    const p = setup(MIXED);
    const lines = (await cli(p.dir, ["check", "--format", "vscode"], p.tools)).out.split("\n");
    expect(lines.find((l) => l.includes("[ruff/F401]"))).toMatch(/: info: （違規基線）F401 found \[ruff\/F401\]$/);
    expect(lines.find((l) => l.includes("[ruff/E501]"))).toContain(": error:");
  });
});

describe("Claude Code hooks with a violation baseline (SPEC §7.3, §7.5)", () => {
  async function hook(name: string, dir: string, input: unknown, tools: ReturnType<typeof setup>["tools"]) {
    let stdout = "";
    const ctx: HookContext = {
      cwd: dir,
      today: TODAY,
      tools,
      write: () => undefined,
      stdout: (t) => (stdout += t),
      stdin: () => Promise.resolve(JSON.stringify(input)),
    };
    await HOOK_HANDLERS[name]?.(ctx);
    return stdout;
  }
  const edit = (dir: string, file: string) => ({ tool_input: { file_path: join(dir, file) } });

  it("post-edit lets an edit of a file with only baselined violations through", async () => {
    const p = setup(SAME);
    expect(await hook("claude-post-edit", p.dir, edit(p.dir, "a.py"), p.tools)).toBe("");
  });

  it("post-edit blocks when the edit adds a violation, and lists only the file it checked", async () => {
    const p = setup({ lint: { "a.py": ["F401", "F401", "F401"], "b.py": ["F841", "F841"] } });
    const out = JSON.parse(await hook("claude-post-edit", p.dir, edit(p.dir, "a.py"), p.tools)) as { reason: string };
    expect(out.reason).toContain("a.py");
    expect(out.reason).not.toContain("b.py");
  });

  it("post-edit does not report a baseline/invalid error: that is left to doctor", async () => {
    const p = setup(SAME, "{oops");
    const out = await hook("claude-post-edit", p.dir, edit(p.dir, "a.py"), p.tools);
    expect(out).not.toContain("baseline/invalid");
  });

  it("stop does not report baselined violations, nor baseline/stale (it checks only the changed files)", async () => {
    const p = setup({ lint: { "a.py": ["F401"] } });
    execFileSync("git", ["init", "-q"], { cwd: p.dir });
    expect(await hook("claude-stop", p.dir, {}, p.tools)).toBe("");
  });

  it("stop blocks when a changed file has more than recorded", async () => {
    const p = setup({ lint: { "a.py": ["F401", "F401", "F401"] } });
    execFileSync("git", ["init", "-q"], { cwd: p.dir });
    expect(await hook("claude-stop", p.dir, {}, p.tools)).toContain('"decision":"block"');
  });
});

describe("fix --code with a violation baseline (SPEC §7.5)", () => {
  it("reports no remaining problem for violations the baseline records", async () => {
    const p = setup(SAME);
    const output: string[] = [];
    const io = quietInteraction(output)(true);
    const code = await runCodeFix({ cwd: p.dir, today: TODAY, tools: p.tools, io, scope: { full: false } });
    expect(code).toBe(0);
    expect(output.join("")).toContain("0 個錯誤、0 個偏離、3 個提示");
    expect(output.join("")).not.toContain("baseline/stale");
  });

  it("still fails for one more than recorded", async () => {
    const p = setup({ lint: { "a.py": ["F401", "F401", "F401"], "b.py": ["F841"] } });
    const io = quietInteraction([])(true);
    expect(await runCodeFix({ cwd: p.dir, today: TODAY, tools: p.tools, io, scope: { full: false } })).toBe(1);
  });
});

describe("check --staged with a violation baseline (SPEC §7.4, §7.5)", () => {
  function stagedRepo(violations: Violations) {
    const p = setup(violations);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: p.dir, encoding: "utf8" });
    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "core.autocrlf", "false");
    git("add", ".");
    git("commit", "-q", "--no-verify", "-m", "setup");
    return { ...p, git };
  }

  it("compares only the staged files and lets recorded violations through", async () => {
    const p = stagedRepo({ lint: { "a.py": ["F401", "F401"], "b.py": ["F841", "F841", "F841"] } });
    writeFileSync(join(p.dir, "a.py"), "x = 2\n");
    p.git("add", "a.py");
    const r = await cli(p.dir, ["check", "--staged"], p.tools);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("baseline/stale");
    expect(r.out).not.toContain("b.py");
  });

  it("blocks a staged file that has more violations than recorded", async () => {
    const p = stagedRepo({ lint: { "a.py": ["F401", "F401", "F401"] } });
    writeFileSync(join(p.dir, "a.py"), "x = 2\n");
    p.git("add", "a.py");
    expect((await cli(p.dir, ["check", "--staged"], p.tools)).code).toBe(1);
  });

  it("the pre-commit hook lets recorded violations through and blocks a new one", async () => {
    const p = stagedRepo({ lint: { "a.py": ["F401", "F401"] } });
    writeFileSync(join(p.dir, "a.py"), "x = 2\n");
    p.git("add", "a.py");
    const written: string[] = [];
    const ctx: HookContext = { cwd: p.dir, today: TODAY, tools: p.tools, write: (t) => written.push(t) };
    expect(await HOOK_HANDLERS["git-pre-commit"]?.(ctx)).toBe(0);
    p.set({ lint: { "a.py": ["F401", "F401", "E501"] } });
    expect(await HOOK_HANDLERS["git-pre-commit"]?.(ctx)).toBe(1);
  });
});
