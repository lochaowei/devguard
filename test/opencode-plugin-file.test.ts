import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { format } from "prettier";
import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "../src/check.ts";
import type { Interaction } from "../src/fix/interaction.ts";
import { runFix } from "../src/fix/run.ts";
import { runInstall } from "../src/hooks/install.ts";
import { declarationLayer } from "../src/layers/declaration.ts";
import { opencodeLayer } from "../src/layers/opencode.ts";
import { isolateGit } from "./git-isolation.ts";
import { TODAY } from "./helpers.ts";

// Real git runs here: keep it off any repo or config outside this file's temp directories.
isolateGit();

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "devguard-opencode-plugin-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const io = (): Interaction => ({
  yes: true,
  interactive: false,
  write: () => undefined,
  confirm: () => Promise.resolve(false),
});

const DECL = "standard: team@1.0.0\ncomponents:\n  - path: ./api\n    language: python\n";
const PLUGIN = ".opencode/plugins/devguard.js";
const read = (dir: string, name: string) => readFileSync(join(dir, name), "utf8");
const install = (dir: string) => runInstall({ cwd: dir, today: TODAY, io: io() });
const findings = async (dir: string) =>
  (await runCheck({ cwd: dir, today: TODAY }, [declarationLayer, opencodeLayer])).findings.filter(
    (f) => f.rule === "settings/opencode",
  );

describe("the opencode plugin file (SPEC §7.3, ADR 0003)", () => {
  it("install generates plain JavaScript with the generated header and leaves opencode.json's other keys alone", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": '{ "model": "x" }\n' });
    await install(dir);
    const text = read(dir, PLUGIN);
    expect(text).toMatch(/^\/\/ 由 CLI 產生/);
    expect(text).toContain('id: "devguard"');
    expect(text).not.toContain("@opencode/plugin");
    const keys = Object.keys(JSON.parse(read(dir, "opencode.json")) as object).sort();
    expect(keys).toEqual(["instructions", "model"]);
  });

  it("makes no change the second time", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": "{}\n" });
    await install(dir);
    const before = read(dir, PLUGIN);
    await install(dir);
    expect(read(dir, PLUGIN)).toBe(before);
    expect(await findings(dir)).toEqual([]);
  });

  it("is not generated for a project without opencode configuration", async () => {
    const dir = repo({ ".devguard.yaml": DECL });
    await install(dir);
    expect(existsSync(join(dir, PLUGIN))).toBe(false);
  });

  it("check reports an edited plugin and fix restores it", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": "{}\n" });
    await install(dir);
    const good = read(dir, PLUGIN);
    writeFileSync(join(dir, PLUGIN), good.replace("const MAX_BLOCKS = 2;", "const MAX_BLOCKS = 99;"));
    const found = await findings(dir);
    expect(found.map((f) => [f.level, f.file])).toEqual([["error", PLUGIN]]);
    expect(found[0]?.fix).toMatch(/^devguard fix/);
    await runFix({ cwd: dir, today: TODAY, io: io() });
    expect(read(dir, PLUGIN)).toBe(good);
    expect(await findings(dir)).toEqual([]);
  });

  it("check reports a missing plugin (an install from before it existed) and fix generates it", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": "{}\n" });
    await install(dir);
    rmSync(join(dir, PLUGIN));
    expect((await findings(dir)).map((f) => f.file)).toEqual([PLUGIN]);
    await runFix({ cwd: dir, today: TODAY, io: io() });
    expect(existsSync(join(dir, PLUGIN))).toBe(true);
  });

  it("never overwrites a plugin devguard did not generate", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": "{}\n" });
    await install(dir);
    writeFileSync(join(dir, PLUGIN), "export default {};\n");
    const found = await findings(dir);
    expect(found[0]?.fix).toContain("不是 devguard 產生的");
    await runFix({ cwd: dir, today: TODAY, io: io() });
    expect(read(dir, PLUGIN)).toBe("export default {};\n");
  });

  it("a project whose only devguard opencode file is an old plugin still gets checked", async () => {
    const dir = repo({ ".devguard.yaml": DECL, [PLUGIN]: "// 由 CLI 產生\nold\n" });
    expect((await findings(dir)).map((f) => f.file)).toContain(PLUGIN);
  });

  it("is stable under Prettier's default style, so a default-formatted project does not change it", async () => {
    const dir = repo({ ".devguard.yaml": DECL, "opencode.json": "{}\n" });
    await install(dir);
    const text = read(dir, PLUGIN);
    expect(await format(text, { filepath: PLUGIN })).toBe(text);
  });
});
