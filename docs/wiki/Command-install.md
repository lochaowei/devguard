# `devguard install`

一次建好三道防線：產生 `fix` 會產生的所有設定（包括 `.vscode/`）、初次建立 Claude Code 設定（`.claude/`），並安裝 git `pre-commit` 與 `pre-push` hook。

導入專案時，在 [`draft`](Command-draft.md) 產生並確認宣告之後執行一次。之後設定有變動，用 [`fix`](Command-fix.md) 維持即可。

本頁的範例都以[示範專案](CLI-Reference.md#示範專案)實際執行取得。

---

## 用法與旗標

```text
devguard install [--yes] [--cwd <dir>]
```

| 旗標 | 作用 |
|---|---|
| `--yes` | 不詢問，預覽後直接套用 |
| `--cwd <dir>` | 專案根目錄 |

互動規則與 `fix` 相同：互動式終端機會詢問；非互動環境沒有 `--yes` 只預覽並以 exit `1` 結束。見 [fix 的互動規則](Command-fix.md#互動規則)。

---

## 執行流程

1. **規劃 git hook**
   1. 偵測既有的 hook 框架，依序找 `.pre-commit-config.yaml`（pre-commit）、`lefthook.yml` / `.yaml` / `.toml` / `.json` / `.jsonc`（也找 `.lefthook.*`、`.config/lefthook.*`）、`.husky/` 目錄（husky）。
   2. **有框架**：不寫 hook 檔，而是在框架設定中加入呼叫 `devguard hook git-pre-commit` 與 `devguard hook git-pre-push` 的項目。已經有的項目不重複加。

      | 框架 | 加入的內容 |
      |---|---|
      | pre-commit | `repos` 中加一個 `repo: local`，hook id 為 `devguard`（pre-commit 階段）與 `devguard-pre-push`，`language: unsupported`、`always_run: true`；並把頂層的 `minimum_pre_commit_version` 設為至少 `"4.4.0"`（沒有就加在檔尾，較低就只改寫這個值，較高就保留）；沒有頂層 `default_stages` 時在檔尾加上 `default_stages: [pre-commit]`（已有就不動，任何值都一樣）。檔案其餘部分維持原樣 |
      | lefthook | `pre-commit.jobs` / `pre-push.jobs` 各加一個 `name: devguard`（原本用 `commands` 寫法的則加在 `commands.devguard`） |
      | husky | 在 `.husky/pre-commit`、`.husky/pre-push` 結尾加一行呼叫 devguard 的指令 |

      YAML 設定檔中與 devguard 項目無關的既有內容逐字保留，例如其他 hook 的 `args: ["--fix"]`、`types: [python]` 不會被改成 `[ "--fix" ]`。

      用 pre-commit 框架需要 **pre-commit 4.4.0 以上**：`language: unsupported` 是 4.4.0 才加入的值（`system` 的新名稱）。設定了 `minimum_pre_commit_version` 後，版本太舊時 pre-commit 會直接說明需要的版本。

      `default_stages: [pre-commit]` 的原因：pre-commit 對沒寫 `stages` 的 hook 預設在所有已安裝的 hook 型別執行。依下一步安裝 pre-push hook 型別後，專案原本只在 commit 跑的 hook 會在每次 `git push` 也跑：push 被專案自己的 hook 擋下，`ruff-check --fix` 之類的 hook 還會在 push 時改動檔案。加上這一行，那些 hook 維持只在 commit 執行；devguard 自己的兩個項目各自寫了 `stages`，不受影響。想讓某個 hook 在 push 也跑，就自行設定 `default_stages`（例如 `[pre-commit, pre-push]`）或該 hook 的 `stages`，`install` 不會改動。

   3. **沒有框架**：寫入 git 實際讀取的 hook 檔（`git rev-parse --git-path hooks/<名稱>`，通常是 `.git/hooks/`；有設定 `core.hooksPath` 時就是那個目錄）。
      - 檔案不存在，或是 devguard 產生的：寫入或更新。
      - 檔案存在但不是 devguard 產生的（手寫的，或 husky v4 等其他工具寫的）：**不覆寫**，只印出要自己加在 hook **開頭**（`#!` 那一行之後的下一行）的那一行，見[既有的 git hook](#既有的-git-hook)。這個 hook 算是沒有安裝，`install` 最後列出它並以 exit `1` 結束。
      - `core.hooksPath` 指向 `/dev/null` 或 `nul`（停用所有 hook）：不寫 hook 檔，只印出衝突。
   4. 檢查 `core.hooksPath` 有沒有衝突，有的話印出來。例如用 pre-commit 框架時設了 `core.hooksPath`（pre-commit 會拒絕安裝），或用 husky 時沒有指向 `.husky/_`。
2. **規劃設定**：與 `fix` 相同的可修正檢查層，差別是 Claude Code 層會**建立**整套 `.claude/` 設定（`fix` 只更新已存在的）。
3. **檢查既有的型別檢查器設定**：Python 元件已有另一個型別檢查器的設定，而且宣告的 `typecheck.tool` 不讀它時，預覽多一段警告。看的是元件目錄的 `pyproject.toml` 的 `[tool.mypy]`、`[tool.pyright]`、`[tool.basedpyright]`，以及 `mypy.ini`、`.mypy.ini`、`pyrightconfig.json`（pyright 與 basedpyright 都讀它）。警告說明可以在 `.devguard.yaml` 宣告 `typecheck.tool` 改用既有的工具；目前宣告的標準不允許那個工具時（例如 `team@1.1.0` 的 `basedpyright`），一併說明要先升級標準。`install` 不會修改宣告，計畫中的其他變更（例如新增 `[tool.mypy] strict = true`）照常列出。

   ```text
   pyproject.toml：警告：已有宣告以外的型別檢查器設定，不會修改宣告；請自行決定
       ./ (Python) 宣告的 typecheck.tool 是 mypy，但 [tool.basedpyright] 是 basedpyright 的設定
       要改用既有的工具，請在 .devguard.yaml 這個元件的 overrides 宣告：
         typecheck.tool: basedpyright
   ```

4. 合併計畫，依互動規則預覽並套用。
5. **提示下一步**：用 pre-commit 或 lefthook 框架時，框架的 hook 要等 `pre-commit install`／`lefthook install` 才會寫進 hooks 目錄，`install` 只把項目加進設定。所以結束時（預覽與套用都一樣），`install` 用與 [`doctor`](Command-doctor.md) 的 `framework-not-installed` 相同的判斷檢查；`pre-commit` 或 `pre-push` 的 hook 還不是該框架產生的（同名但不是框架寫的 hook 也算），就印出框架的安裝指令。pre-commit：

   ```text
   下一步：執行 pre-commit install --hook-type pre-commit --hook-type pre-push，hook 框架才會把 hook 寫進 hooks 目錄（install 不會自動執行）。
   ```

   lefthook：

   ```text
   下一步：執行 lefthook install，hook 框架才會把 hook 寫進 hooks 目錄（install 不會自動執行）。
   ```

   `install` 不會自己執行這條指令，這則提示也不改變 exit code。hook 已經安裝、或不使用 hook 框架（或用 husky，見下方 `core.hooksPath` 的說明）時，不會印出。hooks 目錄依 `core.hooksPath` 決定：lefthook 會把 hook 寫進 `core.hooksPath` 指向的目錄，所以照常檢查。用 pre-commit 框架而設定了 `core.hooksPath` 時則不會印出：pre-commit 這時拒絕安裝，`install` 改為列出這個衝突（與 `doctor` 回報 `hooks-path-conflict` 而非 `framework-not-installed` 一致）。

### 產生的 hook 檔

```sh
#!/bin/sh
# 由 CLI 產生（devguard），請勿手動修改；執行 devguard fix 重新產生
# devguard-hook pre-commit sha256=62296ca6…
command -v devguard >/dev/null 2>&1 || { echo 'devguard：找不到 CLI（devguard），已擋下這次 git commit。安裝：…；要暫時略過檢查可加上 --no-verify' >&2; exit 1; }; exec devguard hook git-pre-commit "$@"
```

- 只有一行 POSIX sh，由 git 呼叫的 `sh` 執行（Windows 上是 Git for Windows 附帶的 `sh`）。
- 第三行的 `sha256` 是檔案其餘內容的 checksum。[`doctor`](Command-doctor.md) 用它判斷 hook 有沒有被改過，`fix` 用它決定要不要重新產生。
- PATH 上找不到 `devguard` 時會**擋下** commit / push 並印出安裝方式，不會默默放行。
- `pre-push` hook 一律安裝，但預設不跑任何檢查：完整測試與覆蓋率只在開發者設定 `DEVGUARD_PRE_PUSH=full` 時執行，否則交給 CI 的 `check --full`。切換時不需要重新執行 `install`。見 [`hook git-pre-push`](Command-hook.md#git-pre-push)。

### 既有的 git hook

hooks 目錄中已經有不是 devguard 產生的 hook 時（例如 husky v4 寫的），`install` 不修改它，預覽改為印出：

```text
.git/hooks/pre-commit：既有的 git hook，不是 devguard 產生的，未修改；devguard 的檢查不會執行，請自行加入
    加在這個 hook 的開頭（#! 那一行之後的下一行）：
    command -v devguard >/dev/null 2>&1 || { echo '…' >&2; exit 1; }; devguard hook git-pre-commit "$@" || exit $?
```

套用其他設定之後，`install` 另外列出沒有安裝的 hook 與路徑，並以 exit `1` 結束（沒有其他檔案要寫入時也一樣）：

```text
以下 git hook 沒有安裝（既有的 hook 不是 devguard 產生的）；請照上方的說明加入那一行：
    .git/hooks/pre-commit
```

- 這一行不用 `exec`，devguard 通過後會繼續執行 hook 原本的內容；devguard 失敗時以它的狀態結束 hook（`|| exit $?`），commit / push 會被擋下。
- 一定要加在**開頭**：hook 中結束腳本的指令之後的內容不會執行。husky 4.1.0–4.3.8 的 hook 以 `. "$(dirname "$0")/husky.sh"` 結尾，`husky.sh` 跑完會直接結束（找不到 husky 設定時也是 `exit 0`）；husky 4.0.x 的 hook 從結尾的 `case` 中結束。加在這兩種 hook 結尾的那一行永遠不會執行。[`doctor`](Command-doctor.md#git-hook-檔不是-devguard-產生的) 會檢查呼叫的位置。
- 既有的 hook 已經呼叫 devguard 時，`install` 把它算成已安裝，不印出這一行。呼叫在載入其他腳本（`. ~/.nvm/nvm.sh` 等，`husky.sh` 以外）之後時也算，`doctor` 只列為提示。

### 產生的 Claude Code 設定

| 檔案 | 內容 |
|---|---|
| `.claude/settings.json` | 註冊三個 hook：`SessionStart` → `claude-session-start`、`PostToolUse`（matcher `Edit\|Write`）→ `claude-post-edit`、`Stop` → `claude-stop`。前兩個設定 `onFailure: "block"`；`Stop` 不設定（`onFailure` 對 `Stop` 無效），舊版產生的 `Stop` 若帶有 `onFailure`，`install` 會移除 |
| `.claude/rules/standards-<元件>-<語言>.md` | 以 frontmatter `paths` 綁定元件的檔案；列出元件的標準項目與目前的偏離 |
| `.claude/skills/standards-doctor/SKILL.md` | `/standards-doctor` skill：嵌入 `devguard doctor --format claude --exit-zero` 的結果，開發者同意後才執行 `fix --yes` |

三個 hook 的行為見 [`hook`](Command-hook.md)。

產生的 `.claude/` 檔案已經符合 Prettier 的格式（JSON 依宣告的 `format.printWidth` 決定陣列是否排成一行），用 Prettier 格式化也不會改變內容，不需要加進 `.prettierignore`。

### 產生的 opencode 設定

只支援 opencode 2.x（`@opencode/cli`），而且只在專案已有 `opencode.json(c)`、`.opencode/opencode.json(c)` 或 `.opencode/` 目錄時才產生。沒有這些時不產生任何 opencode 檔案。本機找不到 `opencode` 或 `opencode-cli` 指令時，[`doctor`](Command-doctor.md) 只給提示。不檢查版本，沒有 `opencode.minVersion`。見 [ADR 0002](../../docs/adr/0002-opencode-as-second-line.md)、[ADR 0003](../../docs/adr/0003-generated-opencode-plugin.md)。

| 檔案 | 內容 |
|---|---|
| `opencode.json(c)` 的 `instructions` | 加入 `.claude/rules/standards-*.md`，載入上面共用的規則（opencode 沒有 `paths` 條件，每個 session 載入全部規則）。寫進優先順序最高的既有檔案：`.opencode/opencode.jsonc`、`.opencode/opencode.json`、`opencode.jsonc`、`opencode.json`（`.opencode/` 的會覆蓋根目錄的）；任何一份已有這一項就不重複加入；其他鍵與註解保持不變 |
| `.opencode/commands/standards-doctor.md` | `/standards-doctor` 指令：嵌入 `devguard doctor --format claude --exit-zero` 的結果 |
| `.opencode/plugins/devguard.js` | opencode 自動載入的外掛（純 JavaScript，不 import `@opencode/plugin`，不改 `opencode.json`）：模型用 `edit`／`write`／`patch` 改完檔案後，執行 [`devguard hook opencode-post-edit`](Command-hook.md#opencode-post-edit)，把 lint 與格式問題附在工具結果後給模型；模型要停下來時（`experimental.idle`），執行 [`opencode-stop`](Command-hook.md#opencode-stop)，有問題就讓模型繼續修正，每個 session 連續最多 2 次。啟動 `devguard` 只靠 PATH，找不到時靜默略過 |

外掛的限制：使用者中斷（Esc／Ctrl+C）後不會被擋下；回饋只有模型看得到；`experimental.idle` 在 opencode 2.x 標為 Experimental；只追蹤 `edit`／`write`／`patch` 改的檔案，用 shell 改的不算。外掛是 devguard 產生的檔案：被改過或過舊時 `check`／`doctor` 回報，`devguard fix` 重新產生；專案的 Prettier 設定與預設不同時，把 `.opencode/plugins/devguard.js` 加進 `.prettierignore`。

---

## 輸出與 exit code

| Exit code | 情況 |
|---|---|
| `0` | 已套用，或沒有需要寫入的檔案 |
| `1` | 有需要寫入的檔案但沒有套用（拒絕、非互動環境沒有 `--yes`）；或有 git hook 因為既有的 hook 不是 devguard 產生的而沒有安裝，即使其他設定已經套用，見[既有的 git hook](#既有的-git-hook)；或有檔案因為路徑上有檔案而不是目錄而無法寫入（例如 Windows 上未展開成 symlink 的 `.claude/skills`），即使其他檔案與 git hook 已經套用。見 [fix 的路徑上有檔案而不是目錄](Command-fix.md#路徑上有檔案而不是目錄) |
| `2` | 沒有 hook 框架且不是 git repo：`<dir> 不是 git repo，無法安裝 git hook`；或其他 CLI 失敗 |

「下一步」的提示不影響 exit code。

---

## 範例

```text
$ devguard install
.claude/settings.json：新增，修改 CLI 管理的設定
+{
+  "hooks": {
+    "SessionStart": [
…
.claude/rules/standards-root-typescript.md：新增，重新產生（由 CLI 產生）
+---
+paths:
+  - "**/*.{ts,tsx,mts,cts}"
+---
+
+<!-- 由 CLI 產生（devguard），請勿手動修改；執行 devguard fix 重新產生 -->
+
+# ./ (TypeScript) 的標準（team@1.0.0）
…
.claude/skills/standards-doctor/SKILL.md：新增，重新產生（由 CLI 產生）
…
.git/hooks/pre-commit：新增，重新產生（由 CLI 產生）
…
.git/hooks/pre-push：新增，重新產生（由 CLI 產生）
…
非互動環境：只預覽，沒有套用。加上 --yes 才會套用。
$ devguard install --yes
…
已套用。
```

`.git/hooks/` 不在版本控制中，每位開發者 clone 後都要自己執行一次 `devguard install`。`.claude/` 與 `.vscode/` 則要提交到 git。

---

## 常見錯誤與排解

| 現象 | 原因與處理 |
|---|---|
| `既有的 git hook，不是 devguard 產生的，未修改…`，`install` 以 exit `1` 結束 | 已經有手寫或其他工具（例如 husky v4）的 hook 檔。把印出的那一行加在 hook 開頭（`#!` 之後的下一行），或改用 hook 框架。見[既有的 git hook](#既有的-git-hook) |
| `core.hooksPath = … ：pre-commit 在 core.hooksPath 有設定時拒絕安裝 hook` | 照訊息移除 `core.hooksPath`，再執行 `pre-commit install` 與 `pre-commit install --hook-type pre-push` |
| `core.hooksPath 未設定，husky 的 hook 沒有安裝；請執行 npx husky` | husky 的 hook 要靠 `core.hooksPath` 生效。執行 `npx husky` |
| `下一步：執行 pre-commit install --hook-type pre-commit --hook-type pre-push…`／`下一步：執行 lefthook install…`，或 `doctor` 說 pre-commit／lefthook 的 hook 沒有安裝 | 框架設定中有項目還不夠，要執行這條指令把 hook 寫進 hooks 目錄 |
| commit 時 pre-commit 說需要較新的版本（`minimum_pre_commit_version`），或說不認得 `unsupported` | 本機的 pre-commit 低於 4.4.0。升級 pre-commit（例如 `pip install -U pre-commit`）；後者表示設定還沒有 `minimum_pre_commit_version`，再執行一次 `devguard install` |
| commit 時出現 `devguard：找不到 CLI（devguard），已擋下這次 git commit` | `devguard`（Windows 為 `devguard.exe`）不在 PATH 上。照訊息安裝；緊急時可用 `git commit --no-verify` 暫時略過 |

---

## 相關頁面

- [`hook`](Command-hook.md)：安裝好的 hook 被觸發時做什麼
- [`fix`](Command-fix.md)：之後維持設定
- [`doctor`](Command-doctor.md)：確認 hook 與 Claude Code 是否真的生效
- [快速開始](Quick-Start.md)：導入流程
- 規格：[SPEC §7.2、§7.3、§7.4](../../SPEC.md)
- 實作：[`src/hooks/install.ts`](../../src/hooks/install.ts)、[`src/hooks/frameworks.ts`](../../src/hooks/frameworks.ts)（框架偵測與注入）、[`src/hooks/file.ts`](../../src/hooks/file.ts)（hook 檔與 checksum）、[`src/claude/setup.ts`](../../src/claude/setup.ts)
