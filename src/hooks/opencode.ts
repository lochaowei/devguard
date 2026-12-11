import { join } from "node:path";
import { TOOL_MISSING_RULE } from "../check.ts";
import { CODE_CATEGORIES, type CodeCategory } from "../code/types.ts";
import { claudeFeedback } from "../report/claude.ts";
import { exitCodeFor } from "../report/render.ts";
import { isFile } from "../shared/fs.ts";
import { checkFiles, inProject, print } from "./check-files.ts";
import type { HookContext } from "./pre-commit.ts";

/** The files named on the command line that lie in the project and still exist, as repo-relative paths. */
async function namedFiles(ctx: HookContext): Promise<string[]> {
  const inside = (ctx.args ?? []).flatMap((a) => {
    const rel = inProject(ctx.cwd, a);
    return rel === undefined ? [] : [rel];
  });
  const unique = [...new Set(inside)];
  const exists = await Promise.all(unique.map((f) => isFile(join(ctx.cwd, f))));
  return unique.filter((_, i) => exists[i]);
}

/**
 * The shared body of the opencode hooks: checks only the named files and answers as plain text. exit 0: nothing to
 * report (stdout empty); exit 1: the report is on stdout, for the plugin to hand to the model (SPEC §7.3).
 */
async function runOpencode(ctx: HookContext, categories: readonly CodeCategory[]): Promise<number> {
  const files = await namedFiles(ctx);
  const findings = (await checkFiles(ctx, files, categories)).filter(
    (f) => f.rule === TOOL_MISSING_RULE || (f.file !== undefined && files.includes(f.file)),
  );
  if (exitCodeFor(findings, false) === 0) return 0;
  print(ctx, `${claudeFeedback(findings)}\n`);
  return 1;
}

/** `devguard hook opencode-post-edit <file…>`: lint and format check of the files the model just edited. */
export function runOpencodePostEdit(ctx: HookContext): Promise<number> {
  return runOpencode(ctx, ["lint", "format"]);
}

/** `devguard hook opencode-stop <file…>`: lint, format and type checks of the files this session edited. */
export function runOpencodeStop(ctx: HookContext): Promise<number> {
  return runOpencode(ctx, CODE_CATEGORIES);
}
