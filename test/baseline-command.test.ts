import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASELINE_FILE } from "../src/baseline/file.ts";
import { VERSION } from "../src/main.ts";
import {
  baselineJson,
  baselineText,
  cleanUpProjects,
  cli,
  fakeRuff,
  project,
  type Violations,
} from "./baseline-helpers.ts";

cleanUpProjects();

const FILES = { "a.py": "x\n", "b.py": "y\n" };

/** A project and a fake Ruff whose violations the test can change between runs. */
function setup(violations: Violations, files: Record<string, string> = FILES) {
  const dir = project(files);
  const state = { current: violations };
  const { tools, calls } = fakeRuff(dir, () => state.current);
  return {
    dir,
    calls,
    set: (v: Violations) => (state.current = v),
    run: (...args: string[]) => cli(dir, args, tools),
  };
}

const LINT = { lint: { "a.py": ["F401", "F401", "E501"], "b.py": ["F841"] } };

describe("devguard baseline: creating (SPEC §7.5)", () => {
  it("previews and writes nothing without --yes in a non-interactive run, exit 1", async () => {
    const p = setup(LINT);
    const r = await p.run("baseline");
    expect(r.code).toBe(1);
    expect(existsSync(join(p.dir, BASELINE_FILE))).toBe(false);
    expect(r.out).toContain("將建立 .devguard-baseline.json");
    expect(r.out).toContain("+ a.py  ruff/F401  0 → 2");
    expect(r.out).toContain("非互動環境：只預覽，沒有套用");
  });

  it("writes the sorted baseline with --yes, exit 0", async () => {
    const p = setup(LINT);
    const r = await p.run("baseline", "--yes");
    expect(r.code).toBe(0);
    expect(baselineText(p.dir)).toBe(
      baselineJson({ "a.py": { "ruff/E501": 1, "ruff/F401": 2 }, "b.py": { "ruff/F841": 1 } }, `devguard ${VERSION}`),
    );
  });

  it("does not record formatting violations", async () => {
    const p = setup({ lint: { "a.py": ["F401"] }, format: ["a.py", "b.py"] });
    await p.run("baseline", "--yes");
    expect(JSON.parse(baselineText(p.dir))).toMatchObject({ entries: { "a.py": { "ruff/F401": 1 } } });
    expect(baselineText(p.dir)).not.toContain("format");
    expect(baselineText(p.dir)).not.toContain("b.py");
  });

  it("writes no file when there is nothing to record, exit 0", async () => {
    const p = setup({ format: ["a.py"] });
    const r = await p.run("baseline");
    expect(r.code).toBe(0);
    expect(r.out).toContain("沒有可記錄的違規");
    expect(existsSync(join(p.dir, BASELINE_FILE))).toBe(false);
  });

  it("does not write when a tool failed, so a crash cannot produce an empty baseline", async () => {
    const p = setup({ crash: true });
    const r = await p.run("baseline", "--yes");
    expect(r.code).toBe(1);
    expect(r.out).toContain("沒有成功執行");
    expect(existsSync(join(p.dir, BASELINE_FILE))).toBe(false);
  });

  it("does not write when the declaration cannot be read", async () => {
    const p = setup(LINT, { ".devguard.yaml": "standard: [oops\n", ...FILES });
    const r = await p.run("baseline", "--yes");
    expect(r.code).toBe(1);
    expect(existsSync(join(p.dir, BASELINE_FILE))).toBe(false);
  });

  it("rejects file arguments as a usage error, exit 2", async () => {
    const p = setup(LINT);
    expect((await p.run("baseline", "a.py")).code).toBe(2);
  });
});

describe("devguard baseline: shrinking (SPEC §7.5)", () => {
  async function recorded() {
    const p = setup(LINT);
    await p.run("baseline", "--yes");
    return p;
  }

  it("is up to date when nothing changed: exit 0 and the file is not rewritten", async () => {
    const p = await recorded();
    const before = baselineText(p.dir);
    const r = await p.run("baseline");
    expect(r.code).toBe(0);
    expect(r.out).toContain("已是最新");
    expect(baselineText(p.dir)).toBe(before);
  });

  it("lowers counts and drops keys that are fixed", async () => {
    const p = await recorded();
    p.set({ lint: { "a.py": ["F401"] } });
    const r = await p.run("baseline", "--yes");
    expect(r.code).toBe(0);
    expect(r.out).toContain("將縮減");
    expect(r.out).toContain("- a.py  ruff/F401  2 → 1");
    expect(r.out).toContain("- a.py  ruff/E501  1 → 0");
    expect(r.out).toContain("- b.py  ruff/F841  1 → 0");
    expect(JSON.parse(baselineText(p.dir))).toEqual({
      version: 1,
      createdBy: `devguard ${VERSION}`,
      entries: { "a.py": { "ruff/F401": 1 } },
    });
  });

  it("keeps the createdBy of the devguard that made the file", async () => {
    const p = setup(LINT);
    writeFileSync(join(p.dir, BASELINE_FILE), baselineJson({ "a.py": { "ruff/F401": 5 } }, "devguard 0.0.1"));
    await p.run("baseline", "--yes");
    expect(JSON.parse(baselineText(p.dir))).toMatchObject({ createdBy: "devguard 0.0.1" });
  });

  it("never adds a new violation or raises a count", async () => {
    const p = await recorded();
    p.set({ lint: { "a.py": ["F401", "F401", "F401", "E501", "I001"], "b.py": ["F841"], "c.py": ["F401"] } });
    const r = await p.run("baseline", "--yes");
    expect(r.code).toBe(0);
    expect(r.out).toContain("已是最新");
    expect(baselineText(p.dir)).toContain('"ruff/F401": 2');
    expect(baselineText(p.dir)).not.toContain("I001");
    expect(baselineText(p.dir)).not.toContain("c.py");
  });

  it("only previews without --yes in a non-interactive run, exit 1, leaving the file as it was", async () => {
    const p = await recorded();
    const before = baselineText(p.dir);
    p.set({});
    const r = await p.run("baseline");
    expect(r.code).toBe(1);
    expect(baselineText(p.dir)).toBe(before);
  });

  it("removes the keys of a deleted file", async () => {
    const p = await recorded();
    p.set({ lint: { "a.py": ["F401", "F401", "E501"] } });
    await p.run("baseline", "--yes");
    expect(baselineText(p.dir)).not.toContain("b.py");
  });

  it("reports a baseline that cannot be used and writes nothing, exit 1, pointing to --reset", async () => {
    const p = setup(LINT);
    writeFileSync(join(p.dir, BASELINE_FILE), "{oops");
    const r = await p.run("baseline", "--yes");
    expect(r.code).toBe(1);
    expect(r.out).toContain("--reset");
    expect(readFileSync(join(p.dir, BASELINE_FILE), "utf8")).toBe("{oops");
  });
});

describe("devguard baseline --reset (SPEC §7.5)", () => {
  it("writes the whole baseline again, accepting new violations and raised counts, and previews them", async () => {
    const p = setup({ lint: { "a.py": ["F401"] } });
    await p.run("baseline", "--yes");
    p.set({ lint: { "a.py": ["F401", "F401"], "b.py": ["E501"] } });
    const preview = await p.run("baseline", "--reset");
    expect(preview.code).toBe(1);
    expect(preview.out).toContain("將重新產生");
    expect(preview.out).toContain("~ a.py  ruff/F401  1 → 2");
    expect(preview.out).toContain("+ b.py  ruff/E501  0 → 1");
    const r = await p.run("baseline", "--reset", "--yes");
    expect(r.code).toBe(0);
    expect(JSON.parse(baselineText(p.dir))).toMatchObject({
      createdBy: `devguard ${VERSION}`,
      entries: { "a.py": { "ruff/F401": 2 }, "b.py": { "ruff/E501": 1 } },
    });
  });

  it("replaces a baseline that cannot be used", async () => {
    const p = setup(LINT);
    writeFileSync(join(p.dir, BASELINE_FILE), "{oops");
    const r = await p.run("baseline", "--reset", "--yes");
    expect(r.code).toBe(0);
    expect(JSON.parse(baselineText(p.dir))).toMatchObject({ version: 1 });
  });

  it("drops entries that are gone as well", async () => {
    const p = setup(LINT);
    await p.run("baseline", "--yes");
    p.set({ lint: { "a.py": ["F401", "F401", "E501"] } });
    await p.run("baseline", "--reset", "--yes");
    expect(baselineText(p.dir)).not.toContain("b.py");
  });
});
