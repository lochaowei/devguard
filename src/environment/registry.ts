import { claudeCodeCheck } from "./claude-code.ts";
import { gitHooksCheck } from "./git-hooks.ts";
import { javaRuntimeCheck } from "./java-runtime.ts";
import { opencodeCheck } from "./opencode.ts";
import { createStandardUpgradeCheck } from "./standard-upgrade.ts";
import { vscodeExtensionsCheck } from "./vscode-extensions.ts";
import { vscodeInterpreterCheck } from "./vscode-interpreter.ts";
import type { EnvironmentCheck } from "./types.ts";

export type { EnvironmentCheck, EnvironmentContext } from "./types.ts";

/**
 * The checks only `devguard doctor` runs, in order (SPEC §3.2). A new one (VS Code extensions, Claude Code, Java
 * runtime) only needs a module of its own in `src/environment/` and one line here.
 */
export const ENVIRONMENT_CHECKS: readonly EnvironmentCheck[] = [
  createStandardUpgradeCheck(),
  gitHooksCheck,
  claudeCodeCheck,
  opencodeCheck,
  vscodeExtensionsCheck,
  vscodeInterpreterCheck,
  javaRuntimeCheck,
];
