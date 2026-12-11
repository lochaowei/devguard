import { fixText } from "../fix/category.ts";
import { planChanges } from "../fix/plan.ts";
import { hasOpencodeSetup, opencodeRepairs, usesOpencode } from "../opencode/setup.ts";
import type { Finding } from "../report/finding.ts";
import type { CheckLayer } from "./types.ts";

export interface OpencodeLayerOptions {
  /** `install`: plan the setup where the project configures opencode. `check` / `fix` only keep an existing one current. */
  create?: boolean;
}

export const OPENCODE_LAYER_ID = "opencode";

/**
 * The opencode files devguard generates (SPEC §7.3): the `instructions` entry of `opencode.json(c)` that loads the
 * Claude Code rules, and the `/standards-doctor` command. A file that differs from the standard is an error `fix` repairs.
 */
export function createOpencodeLayer(options: OpencodeLayerOptions = {}): CheckLayer {
  return {
    id: OPENCODE_LAYER_ID,
    fixable: true,
    async run({ cwd, resolution }) {
      if (!resolution?.standard) return { findings: [] };
      const wanted = options.create ? await usesOpencode(cwd) : await hasOpencodeSetup(cwd);
      if (!wanted) return { findings: [] };
      const repairs = await opencodeRepairs(cwd, resolution);
      const plan = await planChanges(cwd, repairs);
      const findings = plan.writes.map((w): Finding => {
        const own = repairs.filter((r) => r.file === w.file);
        return {
          level: "error",
          layer: "config",
          rule: "settings/opencode",
          message: `${w.file}：${w.before === "" ? "缺少" : "與標準不一致的"} opencode 設定`,
          file: w.file,
          fix: fixText("重新產生 opencode 設定", own),
          repairs: own,
        };
      });
      // A command file devguard did not generate is never overwritten; `fix` prints the content instead.
      const foreign = plan.printed
        .filter((p) => p.category === "foreign")
        .map((p): Finding => ({
          level: "error",
          layer: "config",
          rule: "settings/opencode",
          message: `${p.file}：不是 devguard 產生的 opencode 設定`,
          file: p.file,
          fix: `${p.file} 不是 devguard 產生的，不會覆寫；請自行比對（devguard fix 會印出產生的內容，不會自動修改）`,
          repairs: repairs.filter((r) => r.file === p.file),
        }));
      return { findings: [...findings, ...foreign] };
    },
  };
}

export const opencodeLayer: CheckLayer = createOpencodeLayer();
