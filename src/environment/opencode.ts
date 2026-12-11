import { usesOpencode } from "../opencode/setup.ts";
import type { Exec } from "../process/exec.ts";
import type { EnvironmentCheck } from "./types.ts";

/**
 * The commands that run opencode 2.x: `opencode` (npm `@opencode/cli`; a `opencode.cmd` shim on Windows) and
 * `opencode-cli` (the CLI the opencode desktop app installs).
 */
export function opencodeCommands(platform: string = process.platform): string[] {
  const names = ["opencode", "opencode-cli"];
  return platform === "win32" ? names.flatMap((n) => (n === "opencode" ? [n, `${n}.cmd`] : [n])) : names;
}

/** True when one of the opencode commands answers `--version` (`opencode v2.5.1`). */
async function opencodeFound(cwd: string, exec: Exec): Promise<boolean> {
  for (const file of opencodeCommands()) {
    try {
      if ((await exec({ file, args: ["--version"], cwd })).code === 0) return true;
    } catch {
      continue;
    }
  }
  return false;
}

/**
 * opencode on this machine, for a project that configures it (SPEC §7.3). A missing command is only a hint; the
 * version is not checked (no `opencode.minVersion`, ADR 0002).
 */
export const opencodeCheck: EnvironmentCheck = {
  id: "opencode",
  async run({ cwd, exec }) {
    if (!(await usesOpencode(cwd))) return [];
    if (await opencodeFound(cwd, exec)) return [];
    return [
      {
        level: "hint",
        layer: "environment",
        rule: "environment/opencode-missing",
        message: "找不到 opencode 或 opencode-cli 指令，無法使用 /standards-doctor",
        fix: "安裝 opencode 2.x：npm install -g @opencode/cli，或安裝 opencode 桌面版（附帶 opencode-cli）",
      },
    ];
  },
};
