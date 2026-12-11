import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPENCODE_PLUGIN_TEXT } from "../src/opencode/plugin.ts";

/**
 * The generated plugin is loaded the way opencode loads it (a default export `{ id, setup(ctx) }`) and driven with a
 * fake `ctx`. `devguard` is a fake program on PATH (a `.cmd` shim on Windows, as npm installs it), so the real
 * `spawnSync` path, the arguments and the exit codes are exercised.
 */

interface Reply {
  status: number;
  stdout: string;
}
interface Hooks {
  after: (event: Record<string, unknown>) => void;
  idle: (event: Record<string, unknown>) => Promise<void>;
}

const FAKE = `import { appendFileSync, readFileSync } from "node:fs";
appendFileSync(process.env.FAKE_CALLS, JSON.stringify(process.argv.slice(2)) + "\\n");
const reply = JSON.parse(readFileSync(process.env.FAKE_REPLY, "utf8"));
process.stdout.write(reply.stdout);
process.exit(reply.status);
`;

const dirs: string[] = [];
const savedEnv = { ...process.env };
let counter = 0;

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "devguard-oc-plugin-"));
  dirs.push(dir);
  return dir;
}

beforeEach(() => {
  counter += 1;
});
afterEach(() => {
  // Mutate the real environment object: replacing it would lose its case-insensitive PATH on Windows.
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) Reflect.deleteProperty(process.env, key);
  }
  Object.assign(process.env, savedEnv);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Harness {
  root: string;
  hooks: Hooks;
  synthetic: { sessionID: string; text: string }[];
  calls: () => string[][];
  reply: (r: Reply) => void;
  log: () => string;
}

/** Loads the plugin with a fake devguard on PATH (unless `installed` is false) and returns the hooks it registered. */
async function load(installed = true): Promise<Harness> {
  const dir = tempDir();
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const root = join(dir, "project");
  mkdirSync(root);
  writeFileSync(join(dir, "fake.mjs"), FAKE);
  const replyFile = join(dir, "reply.json");
  const callsFile = join(dir, "calls.jsonl");
  const logFile = join(dir, "plugin.log");
  writeFileSync(replyFile, JSON.stringify({ status: 0, stdout: "" }));
  writeFileSync(callsFile, "");
  if (installed) {
    if (process.platform === "win32") {
      writeFileSync(join(bin, "devguard.cmd"), `@node "%~dp0..\\fake.mjs" %*\r\n`);
    } else {
      const shim = join(bin, "devguard");
      writeFileSync(shim, `#!/bin/sh\nexec node "${join(dir, "fake.mjs")}" "$@"\n`);
      chmodSync(shim, 0o755);
    }
  }
  const nodeDir = join(process.execPath, "..");
  process.env.PATH = [
    bin,
    nodeDir,
    process.env.SystemRoot ? join(process.env.SystemRoot, "System32") : "/usr/bin",
  ].join(delimiter);
  process.env.FAKE_CALLS = callsFile;
  process.env.FAKE_REPLY = replyFile;
  process.env.DEVGUARD_OPENCODE_LOG = logFile;

  const file = join(dir, `plugin-${String(counter)}.mjs`);
  writeFileSync(file, OPENCODE_PLUGIN_TEXT);
  const plugin = (await import(`${pathToFileURL(file).href}?v=${String(counter)}`)) as {
    default: { id: string; setup: (ctx: unknown) => void };
  };
  const synthetic: Harness["synthetic"] = [];
  const registered: Partial<Hooks> = {};
  plugin.default.setup({
    location: { directory: root },
    tool: {
      hook: (name: string, cb: Hooks["after"]) => {
        if (name === "execute.after") registered.after = cb;
      },
    },
    session: {
      hook: (name: string, cb: Hooks["idle"]) => {
        if (name === "experimental.idle") registered.idle = cb;
      },
      synthetic: (input: { sessionID: string; text: string }) => {
        synthetic.push(input);
        return Promise.resolve();
      },
    },
  });
  if (!registered.after || !registered.idle) throw new Error("the plugin registered no hooks");
  return {
    root,
    hooks: { after: registered.after, idle: registered.idle },
    synthetic,
    calls: () =>
      readFileSync(callsFile, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as string[]),
    reply: (r) => {
      writeFileSync(replyFile, JSON.stringify(r));
    },
    log: () => (existsSync(logFile) ? readFileSync(logFile, "utf8") : ""),
  };
}

const PROBLEM: Reply = { status: 1, stdout: "devguard：1 個錯誤、0 個偏離、0 個提示\n- 錯誤 a.ts:1 問題 [x/y]\n" };

const edited = (tool: string, input: unknown, content: unknown = [{ type: "text", text: "ok" }]) => ({
  tool,
  status: "completed",
  sessionID: "s1",
  input,
  result: { content },
});

describe("the opencode plugin: execute.after", () => {
  it("runs opencode-post-edit on an edit, with the path resolved against the project root", async () => {
    const h = await load();
    h.hooks.after(edited("edit", { path: "src/a.ts", oldString: "a", newString: "b" }));
    expect(h.calls()).toEqual([["hook", "opencode-post-edit", resolve(h.root, "src/a.ts"), "--cwd", h.root]]);
  });

  it("appends the feedback to the tool's content array, keeping what the tool returned", async () => {
    const h = await load();
    h.reply(PROBLEM);
    const event = edited("edit", { path: "a.ts" });
    h.hooks.after(event);
    const content = event.result.content as { type: string; text: string }[];
    expect(content).toHaveLength(2);
    expect(content[0]?.text).toBe("ok");
    expect(content[1]?.text).toContain("- 錯誤 a.ts:1 問題 [x/y]");
  });

  it("appends to string content, and to output when there is no content", async () => {
    const h = await load();
    h.reply(PROBLEM);
    const asString = edited("write", { filePath: "a.ts" }, "wrote it");
    h.hooks.after(asString);
    expect(asString.result.content).toMatch(/^wrote it\n\n.*- 錯誤 a\.ts:1/s);
    const onlyOutput = {
      tool: "write",
      status: "completed",
      sessionID: "s1",
      input: { file_path: "a.ts" },
      result: { output: "done" },
    };
    h.hooks.after(onlyOutput);
    expect(onlyOutput.result.output).toMatch(/^done\n\n.*- 錯誤 a\.ts:1/s);
  });

  it("leaves the result alone when devguard reports nothing", async () => {
    const h = await load();
    const event = edited("edit", { path: "a.ts" });
    h.hooks.after(event);
    expect(event.result.content).toEqual([{ type: "text", text: "ok" }]);
  });

  it("ignores tools that do not change files, and calls that did not complete", async () => {
    const h = await load();
    h.reply(PROBLEM);
    h.hooks.after(edited("read", { path: "a.ts" }));
    h.hooks.after(edited("shell", { command: "echo hi > a.ts" }));
    h.hooks.after({ ...edited("edit", { path: "a.ts" }), status: "error" });
    h.hooks.after(edited("edit", { oldString: "a" }));
    expect(h.calls()).toEqual([]);
  });

  it("takes every file of a patch", async () => {
    const h = await load();
    const patch =
      "*** Begin Patch\n*** Add File: new.ts\n+x\n*** Update File: old.ts\n*** Move to: moved.ts\n*** Delete File: gone.ts\n*** End Patch\n";
    h.hooks.after(edited("patch", { input: patch }));
    h.hooks.after(edited("apply_patch", patch));
    const [first, second] = h.calls();
    const files = ["new.ts", "old.ts", "moved.ts"].map((f) => resolve(h.root, f));
    expect(first).toEqual(["hook", "opencode-post-edit", ...files, "--cwd", h.root]);
    expect(second).toEqual(first);
  });

  it("treats exit 1 with nothing on stdout as no report (a shell that could not find devguard)", async () => {
    const h = await load();
    h.reply({ status: 1, stdout: "" });
    const event = edited("edit", { path: "a.ts" });
    h.hooks.after(event);
    await h.hooks.idle({ sessionID: "s1", background: [] });
    expect(event.result.content).toEqual([{ type: "text", text: "ok" }]);
    expect(h.synthetic).toEqual([]);
  });

  it("does not throw when devguard exits with an error code, and reports nothing", async () => {
    const h = await load();
    h.reply({ status: 2, stdout: "usage" });
    const event = edited("edit", { path: "a.ts" });
    expect(() => {
      h.hooks.after(event);
    }).not.toThrow();
    expect(event.result.content).toEqual([{ type: "text", text: "ok" }]);
    expect(h.log()).toContain("exited 2");
  });
});

describe("the opencode plugin: experimental.idle", () => {
  it("does nothing for a session that edited nothing", async () => {
    const h = await load();
    h.reply(PROBLEM);
    await h.hooks.idle({ sessionID: "s1", background: [] });
    expect(h.calls()).toEqual([]);
    expect(h.synthetic).toEqual([]);
  });

  it("sends the problems of the files this session edited as a synthetic message", async () => {
    const h = await load();
    h.hooks.after(edited("edit", { path: "a.ts" }));
    h.hooks.after(edited("write", { path: "b.ts" }));
    h.reply(PROBLEM);
    await h.hooks.idle({ sessionID: "s1", background: [] });
    const stop = h.calls().at(-1);
    expect(stop).toEqual(["hook", "opencode-stop", resolve(h.root, "a.ts"), resolve(h.root, "b.ts"), "--cwd", h.root]);
    expect(h.synthetic).toHaveLength(1);
    expect(h.synthetic[0]?.sessionID).toBe("s1");
    expect(h.synthetic[0]?.text).toContain("- 錯誤 a.ts:1 問題 [x/y]");
    expect(h.synthetic[0]?.text).not.toMatch(/請|必須|應該|npm|devguard fix/);
  });

  it("holds a session back at most twice, then lets it stop; the next turn counts again", async () => {
    const h = await load();
    h.hooks.after(edited("edit", { path: "a.ts" }));
    h.reply(PROBLEM);
    for (let i = 0; i < 3; i++) await h.hooks.idle({ sessionID: "s1", background: [] });
    expect(h.synthetic).toHaveLength(2);
    expect(h.synthetic[1]?.text).toContain("第 2 次");
    await h.hooks.idle({ sessionID: "s1", background: [] });
    expect(h.synthetic).toHaveLength(3);
    expect(h.synthetic[2]?.text).toContain("第 1 次");
  });

  it("resets the count when the files are clean", async () => {
    const h = await load();
    h.hooks.after(edited("edit", { path: "a.ts" }));
    h.reply(PROBLEM);
    await h.hooks.idle({ sessionID: "s1", background: [] });
    h.reply({ status: 0, stdout: "" });
    await h.hooks.idle({ sessionID: "s1", background: [] });
    // Edited again after being clean: the count starts from 0, and only the new edit is checked.
    h.hooks.after(edited("edit", { path: "b.ts" }));
    h.reply(PROBLEM);
    await h.hooks.idle({ sessionID: "s1", background: [] });
    expect(h.synthetic.map((s) => s.text.includes("第 1 次"))).toEqual([true, true]);
    expect(h.calls().at(-1)).toEqual(["hook", "opencode-stop", resolve(h.root, "b.ts"), "--cwd", h.root]);
  });

  it("returns at once while background work is running", async () => {
    const h = await load();
    h.hooks.after(edited("edit", { path: "a.ts" }));
    h.reply(PROBLEM);
    const before = h.calls().length;
    await h.hooks.idle({ sessionID: "s1", background: [{ kind: "subagent" }] });
    expect(h.calls()).toHaveLength(before);
    expect(h.synthetic).toEqual([]);
  });

  it("keeps sessions apart", async () => {
    const h = await load();
    h.hooks.after(edited("edit", { path: "a.ts" }));
    h.reply(PROBLEM);
    await h.hooks.idle({ sessionID: "other", background: [] });
    expect(h.synthetic).toEqual([]);
    await h.hooks.idle({ sessionID: "s1", background: [] });
    expect(h.synthetic).toHaveLength(1);
  });
});

describe("the opencode plugin: devguard is not installed", () => {
  it("skips silently, keeps the tool result, and logs once", async () => {
    const h = await load(false);
    const event = edited("edit", { path: "a.ts" });
    expect(() => {
      h.hooks.after(event);
    }).not.toThrow();
    expect(() => {
      h.hooks.after(event);
    }).not.toThrow();
    await expect(h.hooks.idle({ sessionID: "s1", background: [] })).resolves.toBeUndefined();
    expect(event.result.content).toEqual([{ type: "text", text: "ok" }]);
    expect(h.synthetic).toEqual([]);
    const log = h.log();
    if (process.platform !== "win32") expect(log.match(/not on PATH/g)).toHaveLength(1);
  });
});
