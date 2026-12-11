import { isAbsolute, relative, resolve } from "node:path";
import { runCheck, TOOL_MISSING_RULE } from "../check.ts";
import type { CodeCategory } from "../code/types.ts";
import { normalizePath } from "../declaration/path.ts";
import { checkBaselined, codeCheckContext, codeTargets } from "../layers/code.ts";
import { declarationLayer } from "../layers/declaration.ts";
import type { CheckLayer } from "../layers/types.ts";
import type { Finding } from "../report/finding.ts";
import type { HookContext } from "./pre-commit.ts";

/** Plain text to the hook's output: stdout when the caller reads it there, otherwise the report stream. */
export function print(ctx: HookContext, text: string): void {
  (ctx.stdout ?? ctx.write)(text);
}

/**
 * The code checks of the given categories (SPEC §7.1), through the same CodeCheckers as `check`; a target keeps
 * only those of its own categories (non-source files get the format check alone).
 */
function codeChecks(categories: readonly CodeCategory[]): CheckLayer {
  return {
    id: "code",
    async run(ctx) {
      const targets = (await codeTargets(ctx)).flatMap((t) => {
        const kept = new Set(categories.filter((c) => t.target.categories.has(c)));
        return kept.size === 0 ? [] : [{ ...t, target: { ...t.target, categories: kept } }];
      });
      return { findings: await checkBaselined(targets, codeCheckContext(ctx), false) };
    },
  };
}

/** Code findings for these repo-relative files. Problems with the declaration itself are left to doctor. */
export async function checkFiles(
  ctx: HookContext,
  files: readonly string[],
  categories: readonly CodeCategory[],
): Promise<Finding[]> {
  if (files.length === 0) return [];
  const scope = { files, full: false };
  const options = { ...ctx, scope, listFiles: () => Promise.resolve([...files]) };
  const result = await runCheck(options, [declarationLayer, codeChecks(categories)]);
  return result.findings.filter((f) => f.layer === "code" || f.rule === TOOL_MISSING_RULE);
}

/** A path from the hook input as a repo-relative path, or undefined when it lies outside the project. */
export function inProject(cwd: string, path: string): string | undefined {
  const rel = relative(cwd, resolve(cwd, path));
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return normalizePath(rel);
}
