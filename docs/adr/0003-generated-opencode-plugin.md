# devguard 產生程式碼形式的 opencode 外掛

ADR 0002 把 opencode 先做成最小版（規則加指令），外掛等原型驗證後再決定。原型（#230）在 opencode 2.5.1 驗證了 `execute.after` 附加回饋、`experimental.idle` 加 `synthetic` 讓模型修正後再停，結論是可行；#232 實作。這是 devguard 第一次**產生程式碼形式的檔案**（`.opencode/plugins/devguard.js`），不只是設定或 Markdown。

## Considered Options

- **產生 `.ts` 外掛、`import { Plugin } from "@opencode/plugin"`**：專案沒有安裝該套件時，專案自己的 `tsc`、ESLint 會找不到模組。原型證實載入器會解析這個 import，但專案的檢查工具不會。
- **發佈 npm 外掛套件，用 `opencode.json` 的 `plugins` 指向**：多一個要發佈、要升版、要在企業鏡像取得的套件，與「CLI 不連外網、套件來源交給使用者」的原則衝突。
- **不做外掛，只靠規則與指令**：規則只是建議，模型不一定遵守；沒有事後把關。
- **產生純 JS、不 import 任何東西、只啟動 `devguard hook opencode-*`（採用）**：外掛內沒有檢查邏輯，檢查全在 devguard，與 Claude 的 hook 共用同一套（`claudeFeedback`、違規基線）。

## Consequences

- SPEC §1、§7.3 與 GLOSSARY 的範圍改為：opencode 的外掛只有 `devguard install` 產生的單一 `.js` 檔；npm 外掛套件與版本檢查仍在範圍外。
- 外掛是 generated 類（SPEC §9.2）：`check` 比對內容，過舊或被改過回報錯誤，`fix` 重新產生；不是 devguard 產生的同名檔案不覆寫。外掛內容改變時，已安裝的專案會看到 `settings/opencode` 錯誤並用 `devguard fix` 更新。
- 外掛靠 PATH 找 `devguard`，找不到時靜默略過並寫記錄檔：沒有安裝 devguard 的開發者不會被擋住，但也沒有這道防線。
- 產生的檔案會被專案自己的格式化與 lint 看到：檔頭有 `/* eslint-disable */`，內容符合 Prettier 預設格式（有測試），格式選項不同的專案要把它加進 `.prettierignore`。
- 依賴標為 Experimental 的 `experimental.idle`：opencode 2.x 改版時外掛可能失效，而載入失敗只寫 WARN log；只能靠 `doctor` 檢查檔案內容，無法檢查 opencode 是否真的載入。
- 仍不新增 `opencode.minVersion`，不發新的標準版本。
- 已知限制見 SPEC §7.3：中斷不觸發 idle、回饋使用者看不到、用 shell 改的檔案不追蹤。
