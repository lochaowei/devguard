/** The opencode plugin devguard generates (SPEC §7.3): post-edit feedback and the stop gate. */
export const OPENCODE_PLUGIN = ".opencode/plugins/devguard.js";

/**
 * Plain JavaScript that imports nothing from opencode (an opencode 2.x plugin, ADR 0003), so the project's own ESLint and
 * tsc have nothing to resolve. It is in Prettier's default style; a project whose Prettier options differ lists the file in
 * .prettierignore. The plugin only starts devguard hook opencode-*.
 */
export const OPENCODE_PLUGIN_TEXT = String.raw`/* eslint-disable */
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Tools that change files. opencode 2.5.1 gives models 'edit' (path, oldString, newString) and 'write' (path, content);
// 'patch' is in its tool registry (a patch text with "*** Add File: x" headers); the others are older or other names.
const EDIT_TOOLS = new Set([
  "edit",
  "write",
  "patch",
  "multiedit",
  "apply_patch",
]);
const PATH_KEYS = ["path", "filePath", "file_path"];
// The most times one session is held back from stopping before devguard lets it go.
const MAX_BLOCKS = 2;
const TIMEOUT_MS = 120000;
const LOG_FILE =
  process.env.DEVGUARD_OPENCODE_LOG ||
  join(tmpdir(), "devguard-opencode-plugin.log");

let warnedMissing = false;

function log(message) {
  try {
    appendFileSync(LOG_FILE, new Date().toISOString() + " " + message + "\n");
  } catch {
    // Logging must never break a session.
  }
}

/** The files a patch text adds, updates or moves to. */
function patchFiles(text) {
  const files = [];
  for (const line of text.split("\n")) {
    const match = /^\*\*\* (?:Add File|Update File|Move to): (.+?)\s*$/.exec(
      line,
    );
    if (match) files.push(match[1]);
  }
  return files;
}

/** The absolute paths of the files a tool call changed. */
function editedFiles(root, input) {
  const found = [];
  if (typeof input === "string") found.push(...patchFiles(input));
  else if (input && typeof input === "object") {
    for (const key of PATH_KEYS) {
      if (typeof input[key] === "string") found.push(input[key]);
    }
    for (const value of Object.values(input)) {
      if (typeof value === "string") found.push(...patchFiles(value));
    }
  }
  return [...new Set(found.map((file) => resolve(root, file)))];
}

/** Runs 'devguard hook <name> <files>': the feedback text when it reports problems, otherwise undefined. */
function runHook(root, name, files) {
  const args = ["hook", name, ...files, "--cwd", root];
  const options = {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: TIMEOUT_MS,
  };
  let result = spawnSync("devguard", args, options);
  // A 'devguard.cmd' shim (npm on Windows) is only found through a shell.
  const missing =
    result.error &&
    (result.error.code === "ENOENT" || result.error.code === "EINVAL");
  if (missing && process.platform === "win32") {
    const line = ["devguard", ...args.map((arg) => '"' + arg + '"')].join(" ");
    result = spawnSync(line, { ...options, shell: true });
  }
  if (result.error) {
    if (result.error.code !== "ENOENT")
      log(name + " failed: " + result.error.message);
    else if (!warnedMissing) {
      warnedMissing = true;
      log("devguard is not on PATH; the opencode plugin does nothing");
    }
    return undefined;
  }
  // A shell that cannot find devguard also exits 1, but prints nothing on stdout.
  const text = (result.stdout || "").trim();
  if (result.status === 1 && text !== "") return text;
  if (result.status !== 0 && result.status !== 1)
    log(name + " exited " + String(result.status));
  return undefined;
}

/** Adds text after what the tool returned, which is what the model reads. */
function appendFeedback(result, text) {
  if (!result) return;
  const extra = "\n\n" + text;
  if (typeof result.content === "string") result.content += extra;
  else if (Array.isArray(result.content))
    result.content = [...result.content, { type: "text", text: extra }];
  else if (typeof result.output === "string") result.output += extra;
  else result.content = [{ type: "text", text: extra }];
}

export default {
  id: "devguard",
  setup(ctx) {
    const root = ctx.location.directory;
    // sessionID -> files the session changed, and how many times it has been held back
    const touched = new Map();
    const blocks = new Map();

    ctx.tool.hook("execute.after", (event) => {
      try {
        if (event.status !== "completed" || !EDIT_TOOLS.has(event.tool)) return;
        const files = editedFiles(root, event.input);
        if (files.length === 0) return;
        const seen = touched.get(event.sessionID) || new Set();
        for (const file of files) seen.add(file);
        touched.set(event.sessionID, seen);
        const text = runHook(root, "opencode-post-edit", files);
        if (text)
          appendFeedback(
            event.result,
            "devguard 檢查剛編輯的檔案，回報：\n" + text,
          );
      } catch (error) {
        log("execute.after: " + String(error));
      }
    });

    ctx.session.hook("experimental.idle", async (event) => {
      try {
        // Background work is still running; the session is woken again when it ends.
        if (event.background && event.background.length > 0) return;
        const seen = touched.get(event.sessionID);
        if (!seen || seen.size === 0) return;
        const text = runHook(root, "opencode-stop", [...seen]);
        if (!text) {
          touched.delete(event.sessionID);
          blocks.delete(event.sessionID);
          return;
        }
        const count = blocks.get(event.sessionID) || 0;
        if (count >= MAX_BLOCKS) {
          // Let the session stop; the next turn starts counting again.
          blocks.delete(event.sessionID);
          return;
        }
        blocks.set(event.sessionID, count + 1);
        await ctx.session.synthetic({
          sessionID: event.sessionID,
          text:
            "devguard 檢查本 session 編輯過的檔案，回報（第 " +
            String(count + 1) +
            " 次，最多 " +
            String(MAX_BLOCKS) +
            " 次）：\n" +
            text,
        });
      } catch (error) {
        log("experimental.idle: " + String(error));
      }
    });
  },
};
`;
