# Glossary

**標準 (Standard)**
某一語言的團隊規範定義：linter 規則、complexity 上限、test coverage 門檻、dependency 規則等。是三道防線共同的單一事實來源。
_Avoid_: 規範文件、設定（「設定」專指落地後的工具設定檔）

**預設標準 (Default Standard)**
CLI 內建的最新 `team` 版本（`defaultStandard()`，目前是 `team@1.4.0`），涵蓋每種語言。`devguard draft` 寫入它，沒有專案宣告時的程式碼檢查也以它為準。不是所有內建標準：較舊的 `team@1.0.0`～`team@1.3.0` 與基線標準也內建，但只在專案宣告時套用。

**基線標準 (Baseline Standard)**
給既有（brownfield）專案先納管用的內建標準 `legacy@1.0.0`：以 `team@1.1.0` 為基礎，放寬覆蓋率、strict 型別檢查、複雜度、禁用套件與 Java 最低版本。只在專案宣告它時套用，之後以 `devguard standard upgrade` 升級到 `team@1.1.0` 或更新的 `team`（目前最新是 `team@1.4.0`）。
_Avoid_: legacy 標準、寬鬆版
和**違規基線**不同：基線標準放寬標準本身；違規基線不改標準，只記錄既有的違規。兩者可以同時使用。

**違規基線 (Violation Baseline)**
`devguard baseline` 在 repo 根目錄寫下的快照檔 `.devguard-baseline.json`，記錄每個檔案、每條 rule 目前有幾筆程式碼違規。檢查時，數量不超過記錄的違規降為提示，只擋新增的；修掉的違規可以從快照縮減，數量只能減少。不改變標準，也不是偏離。格式類違規、工具執行失敗不能放進去。
_Avoid_: 基線（單獨使用時容易和基線標準混淆）、suppressions

**專案宣告 (Project Declaration)**
專案中宣告「本專案採用哪些語言的標準、繼承預設並覆寫哪些項目」的檔案（`.devguard.yaml`）。專案的標準 = 預設標準 + 專案宣告中的覆寫。
_Avoid_: 專案設定

**草稿 (Draft)**
專案尚無 `.devguard.yaml` 時，由 `devguard draft` 依偵測到的元件與既有工具設定產生的專案宣告初稿；比預設寬鬆的覆寫會帶上 `TODO` 理由，填寫後才算通過。

**偏離 (Deviation)**
專案宣告中比預設標準寬鬆的覆寫。必須附理由，檢查時會被標示。

**防線 (Line of Defense)**
標準被執行的時機點：第一道 IDE (VS Code)、第二道 AI 編碼代理（Claude Code；opencode 2.x 用 devguard 產生的外掛，見 ADR 0002、0003）、第三道 pre-commit hook。各防線觸發同一套底層工具與設定檔，只差在時機。

**檢查 (Check)**
驗證專案與開發者環境是否正確落實標準，包含三層環境/設定驗證與程式碼檢查：
- **設定檢查**（`config`）：專案宣告與工具設定檔存在且內容符合標準
- **環境檢查**（`environment`）：本機確實生效（擴充套件已裝、hook 已安裝、Claude Code 版本正確，主要由 `doctor` 執行；`check` 也會回報本機相關的環境發現，例如工具缺少、工具版本不符、工作目錄的 CRLF 換行）
- **一致性檢查**（`consistency`）：三道防線使用的工具與鎖定版本彼此一致且落在標準範圍內
- **程式碼檢查**（`code`）：執行各語言的 lint、format、typecheck，以及 `--full` 時的測試與覆蓋率門檻檢查

**修正 (Fix)**
依標準產生或修改設定檔，使檢查通過。

**診斷 (Doctor)**
對開發者目前的環境執行全部三層檢查，回報缺漏並附上修正指令，但不自行修正。
_Avoid_: 自動安裝

**既有 hook 框架 (Existing Hook Framework)**
專案原本就在使用的 pre-commit、husky 或 lefthook。遇到這種情況時，不覆寫它的 hook，而是在它的設定中加入呼叫標準檢查的項目。

**元件 (Component)**
專案宣告中的一個單位：一個目錄加一種語言。檔案歸屬於路徑前綴最長、而且語言相符的元件；沒有元件涵蓋時，依副檔名推定語言並套用該語言的預設標準。
_Avoid_: 模組、子專案

**排除路徑 (Ignored Path)**
專案宣告頂層 `ignore` 中列出的目錄、檔案或 glob。符合的檔案不歸屬任何元件，也不交給以檔案為單位的檢查，用於範例、第三方嵌入原始碼與自動產生的檔案。測試以元件為單位，不受影響。`ignore` 也管不到以整個目錄為單位執行的工具（`eslint .`、`tsc`、`mypy`）與覆蓋率工具，它們依各自的設定決定範圍。
_Avoid_: 未涵蓋檔案（那是沒有元件涵蓋、仍套用預設標準的檔案）

**風格項目 (Style Item)**
沒有嚴格或寬鬆之分的標準項目，例如行寬。覆寫風格項目不需要理由，也不算偏離。
