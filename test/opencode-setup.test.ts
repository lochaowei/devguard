import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "../src/check.ts";
import type { Interaction } from "../src/fix/interaction.ts";
import { runFix } from "../src/fix/run.ts";
import { runInstall } from "../src/hooks/install.ts";
import { opencodeLayer } from "../src/layers/opencode.ts";
import { declarationLayer } from "../src/layers/declaration.ts";
import { TODAY } from "./helpers.ts";
import { isolateGit } from "./git-isolation.ts";

// Real git runs here: keep it off any repo or config outside this file's temp directories.
isolateGit();

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "devguard-opencode-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

function io(): Interaction {
  return { yes: true, interactive: false, write: () => undefined, confirm: () => Promise.resolve(false) };
}

const DECL = "standard: team@1.0.0\ncomponents:\n  - path: ./api\n    language: python\n";
const GLOB = ".claude/rules/standards-*.md";
const COMMAND = ".opencode/commands/standards-doctor.md";
const read = (dir: string, name: string) => readFileSync(join(dir, name), "utf8");
const instructions = (dir: string, name: string) =>
  (JSON.parse(read(dir, name)) as { instructions?: string[] }).instructions;
const install = (dir: string) => runInstall({ cwd: dir, today: TODAY, io: io() });
const findings = async (dir: string) =>
  (await runCheck({ cwd: dir, today: TODAY }, [declarationLayer, opencodeLayer])).findings.filter(
    (f) => f.rule === "settings/opencode",
  );

describe("opencode setup from install (SPEC §7.3)", () => {
  it("adds the rules glob to instructions and generates the /standards-doctor command", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": '{ "model": "x" }\n' });
    expect(await install(dir)).toBe(0);
    expect(instructions(dir, "opencode.json")).toEqual([GLOB]);
    expect((JSON.parse(read(dir, "opencode.json")) as { model: string }).model).toBe("x");
    const command = read(dir, COMMAND);
    expect(command).toContain("由 CLI 產生");
    expect(command).toContain("!`devguard doctor --format claude --exit-zero`");
    expect(command).toMatch(/^---\ndescription: /);
  });

  it("makes no change the second time", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": "{}\n" });
    await install(dir);
    const before = [read(dir, "opencode.json"), read(dir, COMMAND)];
    await install(dir);
    expect([read(dir, "opencode.json"), read(dir, COMMAND)]).toEqual(before);
    expect(await findings(dir)).toEqual([]);
  });

  it("keeps the user's own instructions and other keys", async () => {
    const own = { model: "x", instructions: ["docs/*.md"], agent: { build: { steps: 3 } } };
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": JSON.stringify(own, null, 2) + "\n" });
    await install(dir);
    expect(instructions(dir, "opencode.json")).toEqual(["docs/*.md", GLOB]);
    const after = JSON.parse(read(dir, "opencode.json")) as typeof own;
    expect(after.model).toBe("x");
    expect(after.agent).toEqual(own.agent);
  });

  it("keeps comments in opencode.jsonc", async () => {
    const text = '{\n  // my model\n  "model": "x", /* keep */\n  "instructions": ["docs/*.md"]\n}\n';
    const dir = repo({ ".devguard.yaml": DECL, "opencode.jsonc": text });
    await install(dir);
    const after = read(dir, "opencode.jsonc");
    expect(after).toContain("// my model");
    expect(after).toContain("/* keep */");
    expect(after).toContain(GLOB);
    expect(existsSync(join(dir, "opencode.json"))).toBe(false);
  });

  it("does nothing for a project without opencode configuration", async () => {
    const dir = repo({ ".devguard.yaml": DECL });
    await install(dir);
    expect(existsSync(join(dir, COMMAND))).toBe(false);
    expect(existsSync(join(dir, "opencode.json"))).toBe(false);
    expect(await findings(dir)).toEqual([]);
  });

  it("creates opencode.json when only .opencode/ exists", async () => {
    const dir = repo({ ".devguard.yaml": DECL, ".opencode/commands/own.md": "hi\n" });
    await install(dir);
    expect(instructions(dir, "opencode.json")).toEqual([GLOB]);
    expect(existsSync(join(dir, COMMAND))).toBe(true);
  });
});

describe("both .opencode/opencode.json and the root opencode.json exist", () => {
  it("writes to the .opencode one, which overrides the root one, and leaves the root file alone", async () => {
    const root = '{ "model": "root" }\n';
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": root, ".opencode/opencode.json": "{}\n" });
    await install(dir);
    expect(instructions(dir, ".opencode/opencode.json")).toEqual([GLOB]);
    expect(read(dir, "opencode.json")).toBe(root);
  });

  it("does not add a second entry when the root file already has it", async () => {
    const dir = repo({
      ".devguard.yaml": DECL,
      "opencode.json": JSON.stringify({ instructions: [GLOB] }),
      ".opencode/opencode.json": "{}\n",
    });
    await install(dir);
    expect(instructions(dir, ".opencode/opencode.json")).toBeUndefined();
    expect(await findings(dir)).toEqual([]);
  });
});

describe("check and fix keep an existing opencode setup current", () => {
  it("says nothing for a project that has not installed it", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": "{}\n" });
    expect(await findings(dir)).toEqual([]);
  });

  it("reports a removed instructions entry and fix restores it", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": "{}\n" });
    await install(dir);
    writeFileSync(join(dir, "opencode.json"), '{ "instructions": ["docs/*.md"] }\n');
    const found = await findings(dir);
    expect(found.map((f) => [f.level, f.file])).toEqual([["error", "opencode.json"]]);
    expect(found[0]?.fix).toMatch(/^devguard fix/);
    expect(await runFix({ cwd: dir, today: TODAY, io: io() })).toBe(0);
    expect(instructions(dir, "opencode.json")).toEqual(["docs/*.md", GLOB]);
    expect(await findings(dir)).toEqual([]);
  });

  it("reports a hand-edited command and fix regenerates it", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": "{}\n" });
    await install(dir);
    const good = read(dir, COMMAND);
    writeFileSync(join(dir, COMMAND), "<!-- 由 CLI 產生 -->\nhand edited\n");
    expect((await findings(dir)).map((f) => f.file)).toEqual([COMMAND]);
    await runFix({ cwd: dir, today: TODAY, io: io() });
    expect(read(dir, COMMAND)).toBe(good);
  });

  it("never overwrites a command devguard did not generate, and says fix only prints it", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": "{}\n" });
    await install(dir);
    writeFileSync(join(dir, COMMAND), "our own command\n");
    const found = await findings(dir);
    expect(found.map((f) => f.file)).toEqual([COMMAND]);
    expect(found[0]?.fix).toContain("不是 devguard 產生的");
    await runFix({ cwd: dir, today: TODAY, io: io() });
    expect(read(dir, COMMAND)).toBe("our own command\n");
  });
});
