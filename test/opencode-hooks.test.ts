import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASELINE_FILE } from "../src/baseline/file.ts";
import { baselineJson, cleanUpProjects, cli, fakeRuff, project, type Violations } from "./baseline-helpers.ts";
import { isolateGit } from "./git-isolation.ts";

isolateGit();
cleanUpProjects();

const FILES = { "a.py": "x\n", "b.py": "y\n", "README.md": "hello\n" };

function setup(violations: Violations, baseline?: string) {
  const dir = project({ ...FILES, ...(baseline === undefined ? {} : { [BASELINE_FILE]: baseline }) });
  const { tools, calls } = fakeRuff(dir, () => violations);
  const run = (name: string, ...files: string[]) => cli(dir, ["hook", name, ...files], tools);
  return { dir, calls, run };
}

const ruffFiles = (calls: { tool: string; args?: readonly string[] }[]) =>
  calls
    .filter((c) => c.tool === "ruff" && c.args?.[0] === "check")
    .flatMap((c) => c.args?.filter((a) => a.endsWith(".py")) ?? []);

describe("devguard hook opencode-post-edit (SPEC §7.3)", () => {
  it("prints plain-text feedback and exits 1 when the edited file has problems", async () => {
    const p = setup({ lint: { "a.py": ["F401"], "b.py": ["F401"] } });
    const r = await p.run("opencode-post-edit", join(p.dir, "a.py"));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^devguard：1 個錯誤/);
    expect(r.out).toContain("a.py");
    expect(r.out).toContain("[ruff/F401]");
    expect(r.out.trim().startsWith("{")).toBe(false);
  });

  it("reports only the named files, even when others have problems", async () => {
    const p = setup({ lint: { "a.py": ["F401"], "b.py": ["F841"] } });
    const r = await p.run("opencode-post-edit", join(p.dir, "a.py"));
    expect(r.out).not.toContain("b.py");
    expect(ruffFiles(p.calls)).toEqual(["a.py"]);
  });

  it("exits 0 with no output when the files are clean", async () => {
    const p = setup({ lint: { "b.py": ["F401"] } });
    const r = await p.run("opencode-post-edit", join(p.dir, "a.py"));
    expect(r).toMatchObject({ code: 0, out: "" });
  });

  it("accepts several files and project-relative paths", async () => {
    const p = setup({ lint: { "a.py": ["F401"], "b.py": ["F841"] } });
    const r = await p.run("opencode-post-edit", "a.py", join(p.dir, "b.py"));
    expect(r.code).toBe(1);
    expect(r.out).toContain("a.py");
    expect(r.out).toContain("b.py");
  });

  it("ignores files outside the project, missing files and no arguments", async () => {
    const p = setup({ lint: { "a.py": ["F401"] } });
    const outside = join(p.dir, "..", "elsewhere.py");
    expect(await p.run("opencode-post-edit", outside)).toMatchObject({ code: 0, out: "" });
    expect(await p.run("opencode-post-edit", join(p.dir, "gone.py"))).toMatchObject({ code: 0, out: "" });
    expect(await p.run("opencode-post-edit")).toMatchObject({ code: 0, out: "" });
    expect(p.calls).toEqual([]);
  });

  it("does not run the type check", async () => {
    const p = setup({});
    await p.run("opencode-post-edit", join(p.dir, "a.py"));
    expect(p.calls.some((c) => c.tool === "mypy")).toBe(false);
  });

  it("lets violations the baseline records through and reports a new one", async () => {
    const baseline = baselineJson({ "a.py": { "ruff/F401": 1 } });
    const same = setup({ lint: { "a.py": ["F401"] } }, baseline);
    expect(await same.run("opencode-post-edit", join(same.dir, "a.py"))).toMatchObject({ code: 0, out: "" });
    const more = setup({ lint: { "a.py": ["F401", "F401"] } }, baseline);
    const r = await more.run("opencode-post-edit", join(more.dir, "a.py"));
    expect(r.code).toBe(1);
    expect(r.out).toContain("a.py");
  });
});

describe("devguard hook opencode-stop (SPEC §7.3)", () => {
  it("also runs the type check, on the named files only", async () => {
    const p = setup({ lint: { "a.py": ["F401"], "b.py": ["F401"] } });
    const r = await p.run("opencode-stop", join(p.dir, "a.py"));
    expect(r.code).toBe(1);
    expect(r.out).not.toContain("b.py");
    expect(p.calls.some((c) => c.tool === "mypy")).toBe(true);
  });

  it("exits 0 when clean, and honours the baseline", async () => {
    const p = setup({ lint: { "a.py": ["F401"] } }, baselineJson({ "a.py": { "ruff/F401": 1 } }));
    expect(await p.run("opencode-stop", join(p.dir, "a.py"))).toMatchObject({ code: 0, out: "" });
  });
});
