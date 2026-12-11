# 第二道防線不只 Claude Code：先支援 opencode 最小版

第二道防線原本等於 Claude Code（SPEC §1、§7.3）。團隊有人改用 opencode，所以第二道防線改為「AI 編碼代理」，先加入 opencode 2.x 的最小版（#231，屬於 #225）。

opencode 有兩條互不相容的產品線：1.x（npm `opencode-ai`）與 2.x（npm `@opencode/cli`），外掛 API 不同，1.x 的外掛不能在 2.x 執行。最小版只用兩個兩條線都有、文件明確的機制：設定檔的 `instructions`，以及 `.opencode/commands/*.md`。

## Considered Options

- **同時支援 1.x 與 2.x**：1.x 已停在 1.19.6 並提示升級，維護兩套設定鍵（`plugin` 與 `plugins`）沒有收益。
- **一開始就做外掛**：事中檢查要靠標為 Experimental 的 `experimental.idle` hook，行為還沒在 Windows 上實測；產生程式碼形式的外掛也會被專案自己的 ESLint、`tsc` 檢查。等原型驗證後另外決定。
- **另外產生一份給 opencode 的規則**：多一份要維護、要同步的檔案。`instructions` 支援 glob，直接指向 `.claude/rules/standards-*.md` 即可。
- **先抽出「代理工具」的共同介面**：目前只有兩個工具，且外掛階段的差異很大，先平行實作，之後再抽。

## Consequences

- SPEC §1 的防線表與 GLOSSARY「防線」改為「AI 編碼代理」；opencode 的外掛與 hook 當時仍在範圍外，後來由 [ADR 0003](0003-generated-opencode-plugin.md) 決定做（#232）。
- 規則共用 `.claude/rules/`：opencode 不讀 `paths` frontmatter，每個 session 載入全部規則，接受這個成本。沒有 Claude Code 設定的專案，`install` 仍會產生這些規則（同一次 `install`），所以 `instructions` 不會指向空的位置。
- `.opencode/opencode.json(c)` 會覆蓋根目錄的 `opencode.json(c)`：devguard 寫進優先順序最高的既有檔案，任何一份已有該項就不重複加入。
- 不新增 `opencode.minVersion`，不發新的標準版本；opencode 2.x 仍在快速改版，版本檢查等外掛階段再決定。
- `.opencode/commands/standards-doctor.md` 是 generated 類，`instructions` 鍵是 managed 類，與 Claude Code 的檔案類別一致（SPEC §9.2）。
