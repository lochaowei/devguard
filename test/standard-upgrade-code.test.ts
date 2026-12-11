import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASELINE_FILE } from "../src/baseline/file.ts";
import { runCli } from "../src/main.ts";
import { team_1_0_0 } from "../src/standard/team-1.0.0.ts";
import type { Standard } from "../src/standard/types.ts";
import { compareViolations } from "../src/standard/upgrade-code.ts";
import { runStandardUpgrade } from "../src/standard/upgrade-run.ts";
import type { ToolRequest, ToolResult, ToolRunner } from "../src/tools/runner.ts";
import { baselineJson, cleanUpProjects, project } from "./baseline-helpers.ts";
import { TODAY } from "./helpers.ts";

cleanUpProjects();

/** team@1.0.0 as the current standard, and a target that moves the type checker from mypy to basedpyright. */
function target(): Standard {
  const item = team_1_0_0.languages.python["typecheck.tool"];
  if (item?.allowed === undefined) throw new Error("no typecheck.tool");
  const typecheck = { ...item, value: "basedpyright", allowed: [...item.allowed, "basedpyright"] };
  const python = { ...team_1_0_0.languages.python, "typecheck.tool": typecheck };
  return { ...team_1_0_0, id: "team@1.1.0", languages: { ...team_1_0_0.languages, python } };
}

const BUNDLED = [team_1_0_0, target()];

const ok: ToolResult = { code: 0, stdout: "", stderr: "" };

const isResult = (found: ToolResult | Record<string, string[]>): found is ToolResult => "stderr" in found;

/**
 * A fake toolchain: only the type checker differs between the standards. mypy (the current standard) finds nothing;
 * basedpyright (the target's) reports `pyright(dir)` or fails.
 */
function fakeTools(dir: string, pyright: () => ToolResult | Record<string, string[]>) {
  const calls: ToolRequest[] = [];
  const tools: ToolRunner = {
    run(req) {
      calls.push(req);
      if (req.tool !== "basedpyright") return Promise.resolve(req.tool === "ruff" ? { ...ok, stdout: "[]" } : ok);
      const found = pyright();
      if (isResult(found)) return Promise.resolve(found);
      const generalDiagnostics = Object.entries(found).flatMap(([file, rules]) =>
        rules.map((rule) => ({ file: join(dir, file), severity: "error", message: `${rule} found`, rule })),
      );
      return Promise.resolve({ code: 1, stdout: JSON.stringify({ generalDiagnostics }), stderr: "" });
    },
    manage: () => Promise.resolve(ok),
  };
  return { tools, calls };
}

async function upgrade(dir: string, tools: ToolRunner, extra: { code?: boolean; apply?: boolean } = {}) {
  let out = "";
  const code = await runStandardUpgrade({
    cwd: dir,
    today: TODAY,
    bundled: BUNDLED,
    apply: false,
    tools,
    write: (t) => (out += t),
    ...extra,
  });
  return { code, out };
}

const FILES = { "a.py": "x\n", "b.py": "y\n" };
const NEW = { "a.py": ["reportA", "reportA", "reportA"], "b.py": ["reportB"] };

describe("devguard standard upgrade --code (SPEC §5.5)", () => {
  it("lists the added code errors per rule; with no baseline file all of them are uncovered", async () => {
    const dir = project(FILES);
    const { tools } = fakeTools(dir, () => NEW);
    const { code, out } = await upgrade(dir, tools, { code: true });
    expect(code).toBe(1);
    expect(out).toContain("basedpyright/reportA｜新增 3 筆（基線涵蓋 0、未涵蓋 3）");
    expect(out).toContain("basedpyright/reportB｜新增 1 筆（基線涵蓋 0、未涵蓋 1）");
    expect(out).toContain("devguard baseline --reset");
    expect(out.indexOf("baseline --reset")).toBeGreaterThan(out.indexOf("要修改的檔案"));
  });

  it("counts the errors the baseline keeps covering as covered, and the rest as uncovered", async () => {
    const dir = project({
      ...FILES,
      [BASELINE_FILE]: baselineJson({
        "a.py": { "basedpyright/reportA": 3 },
        "b.py": { "basedpyright/reportB": 0 + 1 },
      }),
    });
    // b.py: 2 found against 1 recorded, so the whole key fails; a.py: 3 against 3 stays covered.
    const { tools } = fakeTools(dir, () => ({ "a.py": NEW["a.py"], "b.py": ["reportB", "reportB"] }));
    const { out } = await upgrade(dir, tools, { code: true });
    expect(out).toContain("basedpyright/reportA｜新增 3 筆（基線涵蓋 3、未涵蓋 0）");
    expect(out).toContain("basedpyright/reportB｜新增 2 筆（基線涵蓋 0、未涵蓋 2）");
    expect(out).toContain("devguard baseline --reset");
  });

  it("gives no hint when the baseline covers everything", async () => {
    const dir = project({ ...FILES, [BASELINE_FILE]: baselineJson({ "a.py": { "basedpyright/reportA": 5 } }) });
    const { tools } = fakeTools(dir, () => ({ "a.py": NEW["a.py"] }));
    const { out } = await upgrade(dir, tools, { code: true });
    expect(out).toContain("基線涵蓋 3、未涵蓋 0");
    expect(out).not.toContain("baseline --reset");
  });

  it("says so when the target adds no code errors", async () => {
    const dir = project(FILES);
    const { tools } = fakeTools(dir, () => ({}));
    const { out } = await upgrade(dir, tools, { code: true });
    expect(out).toMatch(/升級後新增的程式碼錯誤.*\n {2}無\n/);
    expect(out).not.toContain("baseline --reset");
  });

  it("treats everything as uncovered when the baseline file is unusable, and says so", async () => {
    const dir = project({ ...FILES, [BASELINE_FILE]: "not json" });
    const { tools } = fakeTools(dir, () => NEW);
    const { out } = await upgrade(dir, tools, { code: true });
    expect(out).toContain("基線涵蓋 0、未涵蓋 3");
    expect(out).toContain("違規基線檔無法使用");
  });

  it("does not compare when a code tool failed to run (code/tool-failed), and gives no baseline hint", async () => {
    const dir = project(FILES);
    const { tools } = fakeTools(dir, () => ({ code: 2, stdout: "", stderr: "boom" }));
    const { code, out } = await upgrade(dir, tools, { code: true });
    expect(code).toBe(1);
    expect(out).toContain("無法比較：目標標準的程式碼檢查沒有成功執行");
    expect(out).not.toContain("筆（基線涵蓋");
    expect(out).not.toContain("baseline --reset");
  });

  it("without --code runs no code tool and prints no code section", async () => {
    const dir = project(FILES);
    const { tools, calls } = fakeTools(dir, () => NEW);
    const plain = await upgrade(dir, tools);
    expect(calls).toEqual([]);
    expect(plain.out).not.toContain("程式碼錯誤");
    expect(plain.code).toBe(1);
    const withCode = await upgrade(dir, tools, { code: true });
    // The code section is the only difference.
    const strip = (t: string) => t.replace(/升級後新增的程式碼錯誤[^]*?\n\n/, "").replace(/升級後可執行[^\n]*\n/, "");
    const squeeze = (t: string) => t.replace(/\n{2,}/g, "\n").trim();
    expect(squeeze(strip(withCode.out))).toBe(squeeze(plain.out));
  });

  it("--apply --code shows the preview, then applies as without --code; the exit code does not change", async () => {
    const dir = project(FILES);
    const { tools } = fakeTools(dir, () => NEW);
    const { code, out } = await upgrade(dir, tools, { code: true, apply: true });
    expect(code).toBe(0);
    expect(out).toContain("基線涵蓋 0、未涵蓋 3");
    expect(out).toContain("已套用。");
    expect(out).not.toContain("只預覽");
  });

  it("is reachable from the CLI as `standard upgrade --code`", async () => {
    const dir = project(FILES);
    const { tools } = fakeTools(dir, () => NEW);
    let out = "";
    const code = await runCli(["standard", "upgrade", "--code", "--cwd", dir], {
      cwd: dir,
      today: TODAY,
      tools,
      stdout: (t) => (out += t),
      stderr: () => undefined,
      stdin: () => Promise.resolve(""),
    });
    // The CLI bundles the real standards; this project is on team@1.0.0, so a newer real one exists or it is current.
    expect([0, 1]).toContain(code);
    expect(out).toContain("標準");
  });
});

describe("compareViolations: what the target adds beyond the current standard", () => {
  const entries = (o: Record<string, Record<string, number>>) =>
    new Map(Object.entries(o).map(([f, r]) => [f, new Map(Object.entries(r))]));

  it("counts only the increase of a rule whose threshold got stricter (e.g. complexity)", () => {
    const before = entries({ "a.py": { "ruff/C901": 1 } });
    const after = entries({ "a.py": { "ruff/C901": 4 }, "b.py": { "ruff/C901": 2 } });
    expect(compareViolations(before, after, entries({}))).toEqual([
      { rule: "ruff/C901", added: 5, covered: 0, uncovered: 5 },
    ]);
  });

  it("covers a key only while its whole count is within the recorded one", () => {
    const before = entries({ "a.py": { "ruff/C901": 2 } });
    const after = entries({ "a.py": { "ruff/C901": 4 }, "b.py": { "ruff/C901": 3 } });
    const baseline = entries({ "a.py": { "ruff/C901": 4 }, "b.py": { "ruff/C901": 2 } });
    expect(compareViolations(before, after, baseline)).toEqual([
      { rule: "ruff/C901", added: 5, covered: 2, uncovered: 3 },
    ]);
  });

  it("ignores rules that are fewer or unchanged", () => {
    const same = entries({ "a.py": { "ruff/F401": 2 } });
    expect(compareViolations(same, same, entries({}))).toEqual([]);
    expect(compareViolations(same, entries({}), entries({}))).toEqual([]);
  });
});
