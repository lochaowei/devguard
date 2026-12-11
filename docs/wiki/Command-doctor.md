# `devguard doctor`

`check` 的設定與程式碼檢查，再加上**本機環境**的檢查：工具是否已安裝、git hook 是否生效、VS Code 擴充套件、Claude Code、Java 執行環境、標準是否有更新。只回報並附上修正方式，不修改任何東西。

適合在新電腦、clone 完專案、或「hook 好像沒有作用」時執行。VS Code 的 `standards: doctor` task 在開啟資料夾時執行 `doctor --quiet`；Claude Code 的 SessionStart hook 與 `/standards-doctor` skill 也是用它；opencode 的 `/standards-doctor` 指令嵌入 `doctor --format claude --exit-zero` 的結果。

專案有 `opencode.json(c)` 或 `.opencode/` 時，`doctor` 也會確認本機找得到 `opencode`（npm `@opencode/cli`，Windows 同時試 `opencode.cmd`）或 `opencode-cli`（opencode 桌面版附帶的 CLI）：以 `--version` 偵測，兩者都找不到只給一筆**提示**（`environment/opencode-missing`），不影響 exit code，並說明安裝方式（`npm install -g @opencode/cli` 或安裝桌面版）。不檢查版本，也沒有「從未執行過」的檢查。專案已有 devguard 的 opencode 設定、但 `.opencode/plugins/devguard.js` 不存在、過舊或被改過時，`doctor` 回報 `settings/opencode` 錯誤，修正指令是 `devguard fix`（opencode 載入外掛失敗只寫 WARN log、使用者不會被通知，所以由 `doctor` 檢查檔案）。

本頁的範例都以[示範專案](CLI-Reference.md#示範專案)實際執行取得。

---

## 用法與旗標

```text
devguard doctor [--quiet] [--exit-zero] [--format text|json|sarif|vscode|claude] [--strict] [--verbose] [--cwd <dir>]
```

| 旗標 | 作用 |
|---|---|
| `--quiet` | 只輸出錯誤與偏離；沒有問題時什麼都不輸出 |
| `--exit-zero` | 有問題時也以 `0` 結束（給 `/standards-doctor` skill 嵌入結果用） |
| `--format`、`--strict`、`--verbose`、`--cwd` | 與 [`check`](Command-check.md#用法與旗標) 相同 |

`doctor` 不接受檔案，`devguard doctor src/a.ts` 會以 exit `2` 結束：`doctor 不接受檔案`。`--only`、`--full`、`--staged` 對 `doctor` 沒有作用。

---

## 執行流程

1. 執行 `check` 的檢查層，但**不跑測試與覆蓋率**（`doctor` 不支援 `--full`）。
2. 專案工具沒有安裝時，與 `check` 一樣列成一筆 `environment/tool-missing` 錯誤（附安裝指令），繼續跑完其他檢查。同一個工具只報一次。
3. 依序執行 `environment` 層的檢查：

| 順序 | 檢查 | 規則 ID（`environment/…`） | 什麼時候檢查 |
|---|---|---|---|
| 1 | 標準是否有更新：CLI 內建了宣告標準的較新 minor / patch 版本，提示執行 [`standard upgrade`](Command-standard-upgrade.md) | — | 一律 |
| 2 | git hook：`core.hooksPath` 沒有停用 hook 或與框架衝突；hook 檔存在、是 devguard 的、checksum 沒變；或 hook 框架的設定有呼叫 devguard，且 pre-commit 框架已執行 `pre-commit install`、lefthook 框架已執行 `lefthook install`（hooks 目錄中有框架為該 hook 產生的檔案）、pre-commit 設定的 `minimum_pre_commit_version` 至少為 `"4.4.0"`、有 devguard 的 pre-push 項目時設定了頂層 `default_stages` | `not-a-git-repo`、`hooks-path-disabled`、`hooks-path-conflict`、`hooks-path-missing`、`hook-missing`、`hook-modified`、`hook-foreign`、`framework-entry-missing`、`framework-not-installed`、`pre-commit-min-version`、`pre-commit-default-stages`（pre-push 的 hook 與項目問題在沒有設定 `DEVGUARD_PRE_PUSH=full` 時只是提示，`pre-commit-default-stages` 則一律是錯誤，見[下方](#pre-push-的問題什麼時候算錯誤)） | 一律 |
| 3 | Claude Code：`claude --version` 達到 `claude.minVersion`；`.git/devguard/claude-last-seen` 存在（SessionStart hook 至少執行過一次） | `claude-version`、`claude-missing`（提示）、`claude-never-ran` | 專案有 devguard 的 Claude Code 設定時 |
| 4 | VS Code 擴充套件：用 `code --list-extensions` 檢查推薦的已安裝、不推薦的沒有安裝；Python 元件的 `python.defaultInterpreterPath`（`.venv`）不存在、但 devguard 使用的專案環境（如 `UV_PROJECT_ENVIRONMENT`）在別處時，提示用 `Python: Select Interpreter` 另外選擇該環境（不改寫 `settings.json`） | 全部是提示，不會讓 `doctor` 失敗：`vscode-extension-missing`、`vscode-interpreter`、`vscode-extension-unwanted`、`vscode-cli-missing`、`vscode-cli-failed` | 宣告有元件時 |
| 5 | 執行 Java 工具的 JDK：`java -version` 的主版本至少是 11（`1.8.0_xxx` 這種舊格式視為 8）。`java.minVersion` 是程式碼的目標版本，Java 8 的專案也要以 JDK 11 以上執行工具（見[各語言預設標準](Language-Standards.md)） | `java-runtime`（提示）；找不到 `java` 時不提示，由 `check` 回報工具執行失敗 | 有 Java 元件時 |

這些檢查只檢查本機狀態並給出指令，不會修改使用者層級的設定（例如 `go env -w`）。

---

## 輸出與 exit code

| Exit code | 情況 |
|---|---|
| `0` | 沒有錯誤；或加上 `--exit-zero` |
| `1` | 有錯誤（包括環境錯誤）；或加上 `--strict` 時有偏離 |
| `2` | 用法錯誤或其他 CLI 本身的失敗 |

---

## 範例

```text
$ devguard doctor
標準：team@1.0.0

./ (TypeScript)
  偏離  覆蓋率門檻 (%)：80 → 10｜理由：舊程式碼的測試在 Q1 補齊｜到期：2027-03-31  [declaration/deviation] .devguard.yaml:6
        需手動修正

（整體）
  提示  VS Code 沒有安裝推薦的擴充套件 dbaeumer.vscode-eslint（若已安裝但被停用，請在 VS Code 中啟用）  [environment/vscode-extension-missing]
        需手動修正：請從公司內部 marketplace 安裝 dbaeumer.vscode-eslint：https://vsmarketplace.example.internal/items?itemName=dbaeumer.vscode-eslint
  提示  VS Code 沒有安裝推薦的擴充套件 esbenp.prettier-vscode（若已安裝但被停用，請在 VS Code 中啟用）  [environment/vscode-extension-missing]
        需手動修正：請從公司內部 marketplace 安裝 esbenp.prettier-vscode：https://vsmarketplace.example.internal/items?itemName=esbenp.prettier-vscode
  提示  VS Code 沒有安裝推薦的擴充套件 vitest.explorer（若已安裝但被停用，請在 VS Code 中啟用）  [environment/vscode-extension-missing]
        需手動修正：請從公司內部 marketplace 安裝 vitest.explorer：https://vsmarketplace.example.internal/items?itemName=vitest.explorer

0 個錯誤、1 個偏離、3 個提示
```

hook 被改過或被刪掉：

```text
$ DEVGUARD_PRE_PUSH=full devguard doctor --quiet
…
  錯誤  git pre-push hook（C:\work\demo\.git\hooks\pre-push）被修改過，checksum 不符  [environment/hook-modified]
        需手動修正：devguard install
…
  錯誤  沒有安裝 git pre-commit hook（C:\work\demo\.git\hooks\pre-commit）  [environment/hook-missing]
        需手動修正：devguard install
```

被改過的 hook 用 `devguard fix --yes` 或 `devguard install --yes` 都能恢復；被刪掉的要用 `install`。

### git hook 檔不是 devguard 產生的

沒有 hook 框架、hook 檔是手寫的或其他工具（例如 husky v4）寫的時，`doctor` 確認它有呼叫 devguard（以 `… hook git-<名稱>` 為指令；`echo` 等只印出文字的指令、here-document 的內容、函式中的呼叫都不算），而且呼叫會被執行：只有出現在第一個**結束腳本**的頂層指令之前才算。結束腳本的指令是：

- `exit`，包括頂層的 `{ exit 0; }`。條件式（`if`、`&&`、`||`）、函式、here-document 中的 `exit`，以及背景執行的 `exit 0 &` 不算。
- 執行其他程式的 `exec`（只做導向的 `exec 1>&2` 不算）。
- husky 4.1.0–4.3.8 的 hook 結尾的 `. "$(dirname "$0")/husky.sh"`：`husky.sh` 跑完會直接結束。
- husky 4.0.x 的 hook（整份腳本內嵌）結尾的 `case $packageManager in … esac`：husky 跑完會直接結束。

husky 1–3 的 hook 跑完 husky 後不會結束，加在結尾的呼叫會執行，但 hook 的 exit code 會變成 devguard 的，husky 失敗不再擋下 commit；仍建議加在開頭。

```text
  錯誤  git pre-commit hook（C:\work\demo\.git\hooks\pre-commit）不是 devguard 產生的，對 devguard 的呼叫在「. "$(dirname "$0")/husky.sh"」之後，不會執行，應移到開頭  [environment/hook-foreign]
        需手動修正：加在這個 hook 的開頭（#! 那一行之後的下一行）：command -v devguard >/dev/null 2>&1 || { … }; devguard hook git-pre-commit "$@" || exit $?
```

完全沒有呼叫 devguard 時，訊息是「不是 devguard 產生的，也沒有呼叫 devguard」，修正方式相同。

呼叫出現在用 `.`／`source` 載入其他腳本（`husky.sh` 以外，例如 `. ~/.nvm/nvm.sh`）之後時，doctor 不讀被載入的腳本，無法確定它會不會結束 hook，所以只列為**提示**（不影響 exit code，`--quiet` 不印出），`install` 也把這個 hook 算成已安裝：

```text
  提示  git pre-commit hook（C:\work\demo\.git\hooks\pre-commit）不是 devguard 產生的，對 devguard 的呼叫在「. ~/.nvm/nvm.sh」之後，載入的腳本如果結束 hook 就不會執行，建議移到開頭  [environment/hook-foreign]
```

見 [`install` 的既有的 git hook](Command-install.md#既有的-git-hook)。

### pre-push 的問題什麼時候算錯誤

pre-push hook 預設不跑任何檢查（見 [`hook git-pre-push`](Command-hook.md#git-pre-push)），所以沒有設定 `DEVGUARD_PRE_PUSH=full` 時，pre-push 的 `hook-missing`、`hook-modified`、`hook-foreign`、`framework-entry-missing`、`framework-not-installed` 只列為**提示**，訊息結尾註明「doctor 所在的 shell 沒有設定 DEVGUARD_PRE_PUSH=full，push 時不跑測試，所以只列為提示」。提示不影響 exit code，`--quiet` 也不會印出。設定之後，這些就和 pre-commit 的問題一樣是錯誤。

`pre-commit-default-stages` 一律是錯誤：設定沒有 `default_stages` 時，專案自己沒寫 `stages` 的 hook 會在每次 push 執行，與 devguard 的 pre-push 做不做事無關。用 `devguard install` 修正（見 [`install`](Command-install.md)）。

`doctor` 讀的是它自己所在 shell 的環境變數，和 `git push` 看到的不一定相同：在另一個終端機、IDE 或 GUI 客戶端 push 時，那邊可能有或沒有設定 `DEVGUARD_PRE_PUSH`。例如只在 Git Bash 用 `DEVGUARD_PRE_PUSH=full git push` 臨時開啟時，`doctor` 仍會把 pre-push 的問題列為提示。`core.hooksPath` 的問題會讓所有 hook 失效，一律是錯誤。

---

## 常見錯誤與排解

| 現象 | 原因與處理 |
|---|---|
| `doctor` 通過，push 時卻被覆蓋率擋下 | `doctor` 不跑測試與覆蓋率。用 `devguard check --full` |
| `environment/vscode-extension-missing`，但擴充套件明明有裝 | 檢查只看預設 profile，而且被停用的擴充套件也算已安裝。擴充套件若裝在其他 profile，請裝到預設 profile；也確認 `code` 指令指向你使用的那個 VS Code |
| 不用 VS Code（IntelliJ IDEA、Cursor、Neovim 等），`doctor` 列出 `vscode-cli-missing` 或 `vscode-extension-missing` | 這些都是提示，不影響 exit code，可以忽略。`--quiet` 不會顯示 |
| `environment/claude-never-ran` | 在專案資料夾啟動 Claude Code，並接受「信任此資料夾」的詢問 |
| `environment/opencode-missing`（提示） | 專案有 opencode 設定，但找不到 `opencode` 與 `opencode-cli`。安裝 `npm install -g @opencode/cli` 或 opencode 桌面版；已安裝卻找不到時，確認它的目錄在 PATH 上 |

---

## 相關頁面

- [`check`](Command-check.md)：`doctor` 的前半段
- [`install`](Command-install.md)：修正 hook 與 Claude Code 的問題
- [`hook`](Command-hook.md)：`claude-session-start` 如何使用 `doctor`
- 規格：[SPEC §3.2、§7.3、§7.4、§10.3、§11](../../SPEC.md)
- 實作：[`src/doctor.ts`](../../src/doctor.ts)、[`src/environment/registry.ts`](../../src/environment/registry.ts)（環境檢查順序）、[`src/environment/`](../../src/environment/)
