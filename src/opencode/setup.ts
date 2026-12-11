import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Resolution } from "../declaration/resolve.ts";
import type { Repair } from "../fix/repair.ts";
import { parseJsonc } from "../settings/config-files.ts";
import { readIfExists } from "../shared/fs.ts";
import { isRecord } from "../shared/guards.ts";
import { workspaceLayout } from "../vscode/workspace.ts";
import { OPENCODE_PLUGIN, OPENCODE_PLUGIN_TEXT } from "./plugin.ts";

/** The opencode files `devguard install` generates (SPEC §7.3). opencode 2.x only (ADR 0002). */
export const OPENCODE_COMMAND = ".opencode/commands/standards-doctor.md";
export { OPENCODE_PLUGIN };
/** The one `instructions` entry devguard manages: the rules the Claude Code setup already generates. */
export const RULES_GLOB = ".claude/rules/standards-*.md";

/** Config files by precedence: `.opencode/opencode.json(c)` overrides the project root's `opencode.json(c)`. */
const CONFIG_FILES = [
  ".opencode/opencode.jsonc",
  ".opencode/opencode.json",
  "opencode.jsonc",
  "opencode.json",
] as const;

const hasRulesEntry = (text: string): boolean => {
  const parsed = parseJsonc(text);
  return isRecord(parsed) && Array.isArray(parsed.instructions) && parsed.instructions.includes(RULES_GLOB);
};

/** The existing opencode config files, highest precedence first, with their text. */
async function existingConfigs(cwd: string): Promise<{ file: string; text: string }[]> {
  const found = await Promise.all(
    CONFIG_FILES.map(async (file) => ({ file, text: await readIfExists(join(cwd, file)) })),
  );
  return found.flatMap((f) => (f.text === undefined ? [] : [{ file: f.file, text: f.text }]));
}

/** The project configures opencode: it has a config file or an `.opencode/` directory. */
export async function usesOpencode(cwd: string): Promise<boolean> {
  if ((await existingConfigs(cwd)).length > 0) return true;
  try {
    return (await stat(join(cwd, ".opencode"))).isDirectory();
  } catch {
    return false;
  }
}

/** The project has devguard's opencode setup: its `instructions` entry in a config file, or its command or plugin file. */
export async function hasOpencodeSetup(cwd: string): Promise<boolean> {
  for (const file of [OPENCODE_COMMAND, OPENCODE_PLUGIN]) {
    if ((await readIfExists(join(cwd, file))) !== undefined) return true;
  }
  return (await existingConfigs(cwd)).some((c) => hasRulesEntry(c.text));
}

/** `/standards-doctor` for opencode: a command, so `!` injects the result (shell blocks bypass tool permissions). */
export const OPENCODE_COMMAND_TEXT = `---
description: 執行 devguard doctor，說明專案標準的檢查結果，經開發者同意後修正
---
# 標準診斷

以下是 \`devguard doctor --format claude\` 的結果：

!\`devguard doctor --format claude --exit-zero\`

請依照結果向開發者說明每一項問題與修正方式。

- 設定類的問題：詢問開發者是否同意，同意後才執行 \`devguard fix --yes\`。
- 程式碼的格式與 lint：同意後執行 \`devguard fix --code <檔案> --yes\`。
- 其餘問題依每一項附的修正方式處理。
- 若上方沒有出現檢查結果，請直接執行 \`devguard doctor --format claude\`。
`;

/**
 * Everything the opencode setup should contain. The `instructions` entry goes into the highest-precedence config file
 * that exists (a new root `opencode.json` when there is none); the other file is left alone, since opencode merges them.
 */
export async function opencodeRepairs(cwd: string, resolution: Resolution): Promise<Repair[]> {
  if (!resolution.standard) return [];
  const configs = await existingConfigs(cwd);
  const target = configs[0]?.file ?? "opencode.json";
  // An entry in any file already loads the rules; a second one would load them twice.
  const present = configs.some((c) => hasRulesEntry(c.text));
  const instructions: Repair[] = present
    ? []
    : [{ op: "add", file: target, path: ["instructions"], value: RULES_GLOB, layout: workspaceLayout(resolution) }];
  return [
    ...instructions,
    { op: "generate", file: OPENCODE_COMMAND, content: OPENCODE_COMMAND_TEXT },
    { op: "generate", file: OPENCODE_PLUGIN, content: OPENCODE_PLUGIN_TEXT },
  ];
}
