import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runDoctor } from "../src/doctor.ts";
import { exitCodeFor } from "../src/report/render.ts";
import { ENVIRONMENT_CHECKS } from "../src/environment/registry.ts";
import { opencodeCheck, opencodeCommands } from "../src/environment/opencode.ts";
import { nodeExec, type Exec } from "../src/process/exec.ts";
import { TODAY } from "./helpers.ts";
import { isolateGit } from "./git-isolation.ts";

// Real git runs here: keep it off any repo or config outside this file's temp directories.
isolateGit();

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "devguard-opencode-env-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [name, text] of Object.entries({ ".devguard.yaml": "standard: team@1.0.0\ncomponents: []\n", ...files })) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

/** Only the commands in `installed` answer `--version` (`opencode v2.5.1`); the others are missing. git is real. */
function opencode(installed: string[]): Exec & { asked: string[] } {
  const asked: string[] = [];
  const exec: Exec = (command) => {
    if (!/^opencode/.test(command.file)) return nodeExec(command);
    asked.push(command.file);
    if (!installed.includes(command.file)) {
      return Promise.reject(Object.assign(new Error(`spawn ${command.file} ENOENT`), { code: "ENOENT" }));
    }
    return Promise.resolve({ code: 0, stdout: "opencode v2.5.1\n", stderr: "" });
  };
  return Object.assign(exec, { asked });
}

async function environment(dir: string, exec: Exec) {
  const { findings: all } = await runDoctor({
    cwd: dir,
    today: TODAY,
    checks: [opencodeCheck],
    exec,
    listFiles: () => Promise.resolve([]),
  });
  const own = all.filter((f) => f.layer === "environment");
  return { findings: own, exitCode: exitCodeFor(own, false) };
}

const CONFIG = { "opencode.json": "{}\n" };

describe("doctor: opencode environment (SPEC §7.3)", () => {
  it("is one of doctor's environment checks", () => {
    expect(ENVIRONMENT_CHECKS).toContain(opencodeCheck);
  });

  it("accepts opencode and opencode-cli names, and opencode.cmd on Windows", () => {
    expect(opencodeCommands("linux")).toEqual(["opencode", "opencode-cli"]);
    expect(opencodeCommands("win32")).toEqual(["opencode", "opencode.cmd", "opencode-cli"]);
  });

  it.each(opencodeCommands())("finds opencode through %s", async (name) => {
    const { findings } = await environment(repo(CONFIG), opencode([name]));
    expect(findings).toEqual([]);
  });

  it("gives only a hint, with install instructions, when neither command is found", async () => {
    const { findings, exitCode } = await environment(repo(CONFIG), opencode([]));
    expect(findings.map((f) => [f.level, f.rule])).toEqual([["hint", "environment/opencode-missing"]]);
    expect(findings[0]?.fix).toContain("npm install -g @opencode/cli");
    expect(findings[0]?.fix).toContain("opencode-cli");
    expect(exitCode).toBe(0);
  });

  it("checks for a project with only an .opencode/ directory", async () => {
    const { findings } = await environment(repo({ ".opencode/commands/own.md": "x\n" }), opencode([]));
    expect(findings.map((f) => f.rule)).toEqual(["environment/opencode-missing"]);
  });

  it("does not look for the command in a project without opencode configuration", async () => {
    const exec = opencode([]);
    expect((await environment(repo({}), exec)).findings).toEqual([]);
    expect(exec.asked).toEqual([]);
  });

  it("does not check the version", async () => {
    const exec: Exec = (command) =>
      /^opencode/.test(command.file)
        ? Promise.resolve({ code: 0, stdout: "opencode v1.0.0\n", stderr: "" })
        : nodeExec(command);
    expect((await environment(repo(CONFIG), exec)).findings).toEqual([]);
  });
});
