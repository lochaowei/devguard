import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyBaseline, countViolations, isBaselinable } from "../src/baseline/apply.ts";
import { BASELINE_FILE, parseBaseline, serializeBaseline } from "../src/baseline/file.ts";
import { shrink } from "../src/baseline/run.ts";
import type { Finding } from "../src/report/finding.ts";
import { baselineJson, cleanUpProjects, finding, project } from "./baseline-helpers.ts";

cleanUpProjects();

const entriesOf = (text: string) => {
  const read = parseBaseline(text);
  if (read.kind !== "ok") throw new Error(`not ok: ${JSON.stringify(read)}`);
  return read.entries;
};

describe("baseline file (SPEC §7.5)", () => {
  it("writes entries sorted by path and rule, without a timestamp, ending in a newline", () => {
    const entries = new Map([
      ["src/z.ts", new Map([["tsc/TS2345", 1]])],
      [
        "app/a.py",
        new Map([
          ["mypy/arg-type", 2],
          ["eslint/b", 1],
          ["eslint/a", 4],
        ]),
      ],
    ]);
    expect(serializeBaseline(entries, "devguard 0.7.0")).toBe(
      [
        "{",
        '  "version": 1,',
        '  "createdBy": "devguard 0.7.0",',
        '  "entries": {',
        '    "app/a.py": {',
        '      "eslint/a": 4,',
        '      "eslint/b": 1,',
        '      "mypy/arg-type": 2',
        "    },",
        '    "src/z.ts": {',
        '      "tsc/TS2345": 1',
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("writes the same text whatever order the entries were built in", () => {
    const a = new Map([
      ["b.py", new Map([["x", 1]])],
      ["a.py", new Map([["y", 2]])],
    ]);
    const b = new Map([
      ["a.py", new Map([["y", 2]])],
      ["b.py", new Map([["x", 1]])],
    ]);
    expect(serializeBaseline(a, "devguard 1")).toBe(serializeBaseline(b, "devguard 1"));
  });

  it("reads back what it wrote", () => {
    const entries = new Map([["src/a.ts", new Map([["eslint/complexity", 3]])]]);
    const text = serializeBaseline(entries, "devguard 0.7.0");
    expect(parseBaseline(text)).toEqual({ kind: "ok", entries, createdBy: "devguard 0.7.0", text });
  });

  it("normalizes a Windows path and adds the counts of paths that become the same file", () => {
    const entries = entriesOf(baselineJson({ "src\\a.ts": { r: 1 }, "src/a.ts": { r: 2, s: 1 }, ".\\b.ts": { r: 1 } }));
    expect(entries).toEqual(
      new Map([
        [
          "src/a.ts",
          new Map([
            ["r", 3],
            ["s", 1],
          ]),
        ],
        ["b.ts", new Map([["r", 1]])],
      ]),
    );
  });

  it.each([
    ["not JSON", "{oops", "不是有效的 JSON"],
    ["an array", "[]", "最外層必須是物件"],
    ["version 2", JSON.stringify({ version: 2, entries: {} }), "version"],
    ["no version", JSON.stringify({ entries: {} }), "version"],
    ["entries as an array", JSON.stringify({ version: 1, entries: [] }), "entries 必須是物件"],
    ["no entries", JSON.stringify({ version: 1 }), "entries 必須是物件"],
    ["a count of 0", JSON.stringify({ version: 1, entries: { "a.ts": { r: 0 } } }), "正整數"],
    ["a fractional count", JSON.stringify({ version: 1, entries: { "a.ts": { r: 1.5 } } }), "正整數"],
    ["a count as text", JSON.stringify({ version: 1, entries: { "a.ts": { r: "2" } } }), "正整數"],
    ["rules as a number", JSON.stringify({ version: 1, entries: { "a.ts": 2 } }), "{ rule: 數量 }"],
    ["an empty path", JSON.stringify({ version: 1, entries: { "": { r: 1 } } }), "空的檔案路徑"],
  ])("rejects %s", (_name, text, reason) => {
    const read = parseBaseline(text);
    expect(read.kind).toBe("invalid");
    expect(read.kind === "invalid" && read.reason).toContain(reason);
  });

  it("accepts a baseline without createdBy and an empty one", () => {
    expect(parseBaseline(JSON.stringify({ version: 1, entries: {} }))).toMatchObject({
      kind: "ok",
      createdBy: undefined,
    });
  });
});

describe("what the baseline may record (SPEC §7.5)", () => {
  it("takes lint, type and complexity errors in a file", () => {
    for (const rule of ["eslint/complexity", "tsc/TS2345", "mypy/arg-type", "ruff/F401", "pmd/X", "biome/lint"]) {
      expect(isBaselinable(finding("a/b.ts", rule))).toBe(true);
    }
  });

  it.each([
    ["ruff/format", finding("a.py", "ruff/format")],
    ["prettier/format", finding("a.ts", "prettier/format")],
    ["spotless/format", finding("A.java", "spotless/format")],
    ["biome/format", finding("a.ts", "biome/format")],
    ["golangci-lint/fmt", finding("a.go", "golangci-lint/fmt")],
    ["code/tool-failed", finding("a.py", "code/tool-failed")],
    ["a finding without a file", finding(undefined, "tsc/TS5083")],
    ["a settings finding that names a file", finding("tsconfig.json", "settings/x", { layer: "config" })],
    ["a hint", finding("a.ts", "tsc/TS2345", { level: "hint" })],
    ["a deviation", finding("a.ts", "eslint/x", { level: "deviation" })],
  ])("leaves out %s", (_name, f) => {
    expect(isBaselinable(f)).toBe(false);
  });

  it("counts only those, per normalized file and rule", () => {
    const counts = countViolations([
      finding("src\\a.ts", "eslint/x"),
      finding("src/a.ts", "eslint/x"),
      finding("src/a.ts", "eslint/y"),
      finding("src/a.ts", "prettier/format"),
      finding("src/a.ts", "code/tool-failed"),
      finding(undefined, "tsc/TS1"),
    ]);
    expect(counts).toEqual(
      new Map([
        [
          "src/a.ts",
          new Map([
            ["eslint/x", 2],
            ["eslint/y", 1],
          ]),
        ],
      ]),
    );
  });
});

/** The baseline a project holds. */
const withBaseline = (entries: Record<string, Record<string, number>>, files: Record<string, string> = {}) =>
  project({ [BASELINE_FILE]: baselineJson(entries), ...files });

const levels = (findings: Finding[]) => findings.map((f) => `${f.level}:${f.rule}`);

describe("applying the baseline to a check (SPEC §7.5)", () => {
  it("returns the findings untouched when there is no baseline file", async () => {
    const found = [finding("a.py", "ruff/F401")];
    const dir = project({ "a.py": "" });
    expect(await applyBaseline(found, { cwd: dir, complete: true })).toBe(found);
  });

  it("turns violations within the recorded count into hints with the rule kept and a prefix on the message", async () => {
    const dir = withBaseline({ "a.py": { "ruff/F401": 2 } }, { "a.py": "" });
    const found = [finding("a.py", "ruff/F401"), finding("a.py", "ruff/F401")];
    const result = await applyBaseline(found, { cwd: dir, complete: true });
    expect(result).toEqual([
      { ...found[0], level: "hint", message: "（違規基線）ruff/F401 problem", baselined: true },
      { ...found[1], level: "hint", message: "（違規基線）ruff/F401 problem", baselined: true },
    ]);
  });

  it("lists every violation of a key as an error once it has more than the baseline recorded", async () => {
    const dir = withBaseline({ "a.py": { "ruff/F401": 2 } }, { "a.py": "" });
    const found = [finding("a.py", "ruff/F401"), finding("a.py", "ruff/F401"), finding("a.py", "ruff/F401")];
    const result = await applyBaseline(found, { cwd: dir, complete: true });
    expect(levels(result)).toEqual(["error:ruff/F401", "error:ruff/F401", "error:ruff/F401"]);
    expect(result.every((f) => f.baselined === undefined)).toBe(true);
    expect(result[0]?.message).toBe("ruff/F401 problem（基線記錄 2 筆，目前 3 筆）");
  });

  it("keeps a violation of a rule or file the baseline does not know as an error", async () => {
    const dir = withBaseline({ "a.py": { "ruff/F401": 1 } }, { "a.py": "", "b.py": "" });
    const result = await applyBaseline(
      [finding("a.py", "ruff/F401"), finding("a.py", "ruff/E501"), finding("b.py", "ruff/F401")],
      { cwd: dir, complete: false },
    );
    expect(levels(result)).toEqual(["hint:ruff/F401", "error:ruff/E501", "error:ruff/F401"]);
    expect(result[1]?.message).toBe("ruff/E501 problem（基線記錄 0 筆，目前 1 筆）");
  });

  it("matches a path the tool reported with backslashes", async () => {
    const dir = withBaseline({ "src/a.py": { "ruff/F401": 1 } }, { "src/a.py": "" });
    const [f] = await applyBaseline([finding("src\\a.py", "ruff/F401")], { cwd: dir, complete: false });
    expect(f).toMatchObject({ level: "hint", baselined: true, file: "src\\a.py" });
  });

  it("matches a baseline that was written with backslashes", async () => {
    const dir = project({ [BASELINE_FILE]: baselineJson({ "src\\a.py": { "ruff/F401": 1 } }), "src/a.py": "" });
    const [f] = await applyBaseline([finding("src/a.py", "ruff/F401")], { cwd: dir, complete: false });
    expect(f?.baselined).toBe(true);
  });

  it("never lowers a format finding, a failed tool or a finding outside the code layer, even if recorded", async () => {
    const recorded = { "a.py": { "ruff/format": 1, "code/tool-failed": 1, "settings/x": 1 } };
    const dir = withBaseline(recorded, { "a.py": "" });
    const found = [
      finding("a.py", "ruff/format"),
      finding("a.py", "code/tool-failed"),
      finding("a.py", "settings/x", { layer: "config" }),
    ];
    const result = await applyBaseline(found, { cwd: dir, complete: false });
    expect(result).toEqual(found);
  });

  it("leaves hints and deviations as they were", async () => {
    const dir = withBaseline({ "a.py": { "ruff/F401": 5 } }, { "a.py": "" });
    const found = [
      finding("a.py", "ruff/F401", { level: "hint" }),
      finding("a.py", "ruff/F401", { level: "deviation" }),
    ];
    expect(await applyBaseline(found, { cwd: dir, complete: false })).toEqual(found);
  });

  describe("baseline/stale", () => {
    it("is a hint for each key with fewer violations than recorded, on a complete check", async () => {
      const dir = withBaseline({ "a.py": { "ruff/F401": 3, "ruff/E501": 1 } }, { "a.py": "" });
      const result = await applyBaseline([finding("a.py", "ruff/F401"), finding("a.py", "ruff/E501")], {
        cwd: dir,
        complete: true,
      });
      const stale = result.filter((f) => f.rule === "baseline/stale");
      expect(stale).toHaveLength(1);
      expect(stale[0]).toMatchObject({ level: "hint", fix: "devguard baseline", file: BASELINE_FILE });
      expect(stale[0]?.message).toContain("a.py");
      expect(stale[0]?.message).toContain("ruff/F401");
      expect(stale[0]?.message).toContain("3");
    });

    it("is given for a file that no longer exists", async () => {
      const dir = withBaseline({ "gone.py": { "ruff/F401": 1 } });
      const [stale] = await applyBaseline([], { cwd: dir, complete: true });
      expect(stale).toMatchObject({ rule: "baseline/stale", level: "hint" });
      expect(stale?.message).toContain("gone.py 已不存在");
    });

    it("says the count fell, not that the file is gone, when the file still exists", async () => {
      const dir = withBaseline({ "a.py": { "ruff/F401": 1 } }, { "a.py": "" });
      const [stale] = await applyBaseline([], { cwd: dir, complete: true });
      expect(stale?.message).not.toContain("已不存在");
    });

    it("is not given when the count is the same or higher", async () => {
      const dir = withBaseline({ "a.py": { "ruff/F401": 1 } }, { "a.py": "" });
      const same = await applyBaseline([finding("a.py", "ruff/F401")], { cwd: dir, complete: true });
      const more = await applyBaseline([finding("a.py", "ruff/F401"), finding("a.py", "ruff/F401")], {
        cwd: dir,
        complete: true,
      });
      expect(same.map((f) => f.rule)).toEqual(["ruff/F401"]);
      expect(more.map((f) => f.rule)).toEqual(["ruff/F401", "ruff/F401"]);
    });

    it("is not given when the check covered only some files or categories", async () => {
      const dir = withBaseline({ "a.py": { "ruff/F401": 1 }, "gone.py": { "ruff/F401": 1 } }, { "a.py": "" });
      expect(await applyBaseline([], { cwd: dir, complete: false })).toEqual([]);
    });

    it("is not given when a tool did not run, whose violations are missing from the findings", async () => {
      const dir = withBaseline({ "a.py": { "ruff/F401": 1 } }, { "a.py": "" });
      for (const rule of ["code/tool-failed", "environment/tool-missing"]) {
        const found = [finding(undefined, rule, { layer: rule.startsWith("code") ? "code" : "environment" })];
        expect(await applyBaseline(found, { cwd: dir, complete: true })).toEqual(found);
      }
    });
  });

  describe("baseline/invalid", () => {
    it("is a settings-layer error that leaves the other findings as they were", async () => {
      const dir = project({ [BASELINE_FILE]: "{oops", "a.py": "" });
      const found = [finding("a.py", "ruff/F401")];
      const result = await applyBaseline(found, { cwd: dir, complete: true });
      expect(result).toHaveLength(2);
      expect(result[0]).toBe(found[0]);
      expect(result[1]).toMatchObject({
        level: "error",
        layer: "config",
        rule: "baseline/invalid",
        file: BASELINE_FILE,
      });
      expect(result[1]?.message).toContain("不是有效的 JSON");
      expect(result[1]?.fix).toContain("devguard baseline --reset");
    });

    it("is also reported for a baseline with a wrong version", async () => {
      const dir = project({ [BASELINE_FILE]: JSON.stringify({ version: 2, entries: {} }) });
      const result = await applyBaseline([], { cwd: dir, complete: false });
      expect(result.map((f) => f.rule)).toEqual(["baseline/invalid"]);
    });

    it("is not reported for a directory with the baseline's name: that is no baseline file", async () => {
      const dir = project({ [`${BASELINE_FILE}/x`]: "" });
      expect((await applyBaseline([], { cwd: dir, complete: false })).map((f) => f.rule)).toEqual([]);
    });
  });

  it("picks up a baseline file written after the project was created", async () => {
    const dir = project({ "a.py": "" });
    writeFileSync(join(dir, BASELINE_FILE), baselineJson({ "a.py": { "ruff/F401": 1 } }));
    const [f] = await applyBaseline([finding("a.py", "ruff/F401")], { cwd: dir, complete: false });
    expect(f?.baselined).toBe(true);
  });
});

describe("shrinking the recorded counts (SPEC §7.5)", () => {
  const recorded = entriesOf(baselineJson({ "a.py": { x: 3, y: 1 }, "b.py": { x: 2 } }));

  it("lowers a count to what is left and drops a key that reached 0 or a file that is gone", () => {
    const actual = new Map([["a.py", new Map([["x", 1]])]]);
    expect(shrink(recorded, actual)).toEqual(new Map([["a.py", new Map([["x", 1]])]]));
  });

  it("keeps a count that is the same", () => {
    expect(shrink(recorded, recorded)).toEqual(recorded);
  });

  it("never raises a count or adds a key, however many violations there are now", () => {
    const actual = new Map([
      [
        "a.py",
        new Map([
          ["x", 9],
          ["z", 4],
        ]),
      ],
      ["c.py", new Map([["x", 1]])],
    ]);
    expect(shrink(recorded, actual)).toEqual(new Map([["a.py", new Map([["x", 3]])]]));
  });
});
