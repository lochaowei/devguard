# opencode 2.x 外掛原型實測（#230）

> [!NOTE]
> 本文記錄 #230（opencode 2.x 外掛原型）的實機驗證：`execute.after` 回饋、`experimental.idle` 加 `synthetic`、Windows 上啟動外部程式、`.js`／`.ts` 外掛。目的是取得實測證據，供 #232（外掛）決定做不做、怎麼做；不含產品程式碼。上層 issue 是 #225。

## 1. 結論摘要

| # | 驗證項目 | 結論 |
|---|---|---|
| 1 | `execute.after` 修改 `result.content` 後模型看得到嗎 | **看得到**。3 個免費模型都能逐字複述附加的標記字串。附加內容只進模型的上下文，終端機的 diff 顯示不含它 |
| 2 | `experimental.idle` 加 `synthetic` 能讓模型修正後再停嗎 | **能**。同一次 `opencode run` 內模型被叫回去修正再停；外掛自己計數的上限（2 次）有效；**中斷後 idle 不會觸發** |
| 3 | Windows 上怎麼啟動 `devguard` | 外掛跑在 **Bun 1.4.4**，用 `node:child_process`（`spawnSync`／`execFile`）、`Bun.$`、`Bun.spawn` 都可以；`PATH` 找得到 `devguard.exe`；**明確指定 `.cmd` 路徑且不開 shell 會 `EINVAL`**；`ctx.shell` 沒有執行介面。已實際呼叫 `devguard check <檔案> --format claude` 並把結果回饋給模型 |
| 4 | `.js`（不 import `@opencode/plugin`）能載入嗎 | **能**，與 `.ts` 行為相同。`.ts` 不論有沒有 `import { Plugin } from "@opencode/plugin"` 都能載入，專案不需要安裝該套件 |
| 5 | 其他 | `opencode-cli --version` 輸出 `opencode v2.5.1`。外掛載入失敗**只寫 WARN 等級的伺服器 log**，預設的 `run` 輸出完全看不到，其他外掛照常載入 |

整體判斷：外掛路線**可行**，建議做（見第 8 節）。

## 2. 環境

- **opencode**：桌面版附帶的 CLI（`opencode-cli.exe`，位於 `%APPDATA%\ai.opencode.desktop\cli\2.5.1-x64\`），`--version` 輸出 `opencode v2.5.1`。指令名是 `opencode-cli`；`where opencode` 找不到（對 #231 的偵測有影響）。
- **執行方式**：`opencode-cli run --standalone --auto -m <模型> "<提示>"`。`--standalone` 用私有伺服器，不干擾桌面版；`--auto` 自動核准權限；`--print-logs --log-level warn` 把伺服器 log 印到 stderr。沒有登入任何 provider。
- **模型**（都是免費模型）：`opencode/big-pickle`、`opencode/deepseek-v4.1-flash-free`、`opencode/nemotron-3.5-super-vl-free`。
- **外掛型別**：`npm pack @opencode/plugin@2.5.1`（連同 `@opencode/schema@2.5.1`、`@opencode/client@2.5.1`）解開閱讀，沒有裝進 devguard 的 `package.json`。
- **測試專案**：devguard repo 外的暫存目錄，`git init`，一個有 ESLint 與 Prettier 問題的 `bad.ts`（`var unused = 1;`、少分號），加上 `.devguard.yaml`、`eslint.config.js` 與用 `devguard fix --yes` 產生的設定。`.opencode/plugins/` 放原型外掛。
- **devguard**：三種都用過。`dist/devguard-windows-x64.exe`（版本字串 `0.1.0`，是舊的建置；外掛實測用這個）、PATH 上的 `devguard.exe`（`%USERPROFILE%\.local\bin`，`0.3.1`）、worktree 的 `node src/cli.ts`（`0.6.1`）。外掛只用到 `check <檔案> --only lint --format claude`，這三版都支援。
- **Windows**：Windows 11；外掛執行環境 `process.versions.bun` 是 `1.4.4`（同時 `process.versions.node` 報 `26.3.0`）。

## 3. 外掛形狀（型別與載入規則）

從 `@opencode/plugin@2.5.1` 的 `.d.ts` 與實測得到：

- 外掛檔放 `.opencode/plugins/*.js|ts`，**自動載入**，不需要改 `opencode.json`。使用者全域的 `~/.config/opencode/plugins/` 也會一起載入（log 中看到 Keith 既有的全域外掛與專案外掛同時載入）。
- 檔案要有 **default export**，內容是 `{ id, setup(ctx) }`（Promise 版）；`Plugin.define()` 只是原樣回傳。Effect 版是 `{ id, effect(ctx) }`。載入時的錯誤訊息原文：`Plugin must export a default definition with an id and an effect or setup function`。
- `ctx` 的欄位（實測 `Object.keys(ctx)`）：`app, location, options, agent, aisdk, command, credential, event, experimental, generate, model, provider, integration, mcp, permission, plugin, reference, rpc, skill, storage, tool, vcs, websearch, worktree, session, shell`。`ctx.location.directory` 是專案根目錄。
- `ctx.tool.hook("execute.after", cb)`：`cb` 收到 `{ tool, input, sessionID, agent, messageID, id, status, result | error }`；`status === "completed"` 時 `result: { output?, content?: string | Content[], metadata? }` 可修改。
- `ctx.session.hook("experimental.idle", cb)`：`cb` 收到 `{ sessionID, background[] }`。型別註解原文：「Runs when a Session finishes model work and has no pending input, just before it goes idle. It does not run after interruption, failure, or control-only work … Input admitted by the hook, such as a synthetic message, runs in the same execution instead of the Session going idle.」
- `ctx.session.synthetic({ sessionID, text, description?, metadata?, delivery?: "steer" | "queue", resume? })`。
- `ctx.session.interrupt({ sessionID })`。

實測中觀察到的工具名稱與 `input` 欄位（2.5.1）：

| 工具 | `input` 欄位 | `result.content` |
|---|---|---|
| `edit` | `path`（**可能是相對路徑，也可能是絕對路徑**）、`oldString`、`newString` | 陣列 `[{ type: "text", text }]` |
| `read` | `path` | 陣列 |
| `glob` | `pattern` | 陣列 |
| `shell` | `command`、`workdir` | — |

`write`、`apply_patch`、`multiedit` 這幾個名稱**沒有在實測中出現**（模型只用了 `edit`），型別也沒有列工具清單；#232 實作時要用 `ctx.tool.list()` 或另外實測確認哪些工具會改檔案。

## 4. 驗證 1：`execute.after` 的回饋模型看得到嗎

**做法**：外掛在 `edit` 完成後執行 devguard，把 `\n\n[ZEBRA-7Q3X] devguard exit=<code>\n<輸出>` 當成一個新的 `{type:"text"}` 附加到 `result.content`；提示要求模型逐字引用 edit 工具輸出中含 `ZEBRA` 的那一行。

**證據**（外掛 log，`execute.after.mutated` 表示原本的 `content` 是陣列）：

```text
10:07:43.530Z execute.after {"tool":"edit","status":"completed","input":{"path":"<project>\\bad.ts","oldString":"export function add(a: number, b: number) {","newString":"export function sum(a: number, b: number) {"},...}
10:07:43.753Z devguard.run {"status":2,"ms":222,"files":["<project>\\bad.ts"]}
10:07:43.754Z execute.after.mutated {"beforeType":"object","isArray":true}
```

模型的回覆：

| 模型 | 回覆中複述的內容 |
|---|---|
| `big-pickle` | `[ZEBRA-7Q3X] devguard exit=2` |
| `deepseek-v4.1-flash-free` | `[ZEBRA-7Q3X] devguard exit=1`，修正後再次引用 `[ZEBRA-7Q3X] devguard exit=0` |
| `nemotron-3.5-super-vl-free` | 沒有被要求複述；看到回饋後回覆「The lint warnings about `var unused` were pre-existing and unrelated to the rename」，代表收到了 |

**結論**：機制把訊息送到了模型（三個模型都引用或回應了附加的內容，不是模型能力問題）。附加的內容**不會顯示在終端機**：`opencode run` 印出的 edit 結果只有 diff（`Index: bad.ts …`），沒有 `ZEBRA`。使用者看不到回饋，只有模型看得到。

**行為觀察**：只靠 `execute.after` 的回饋，弱模型不一定會處理。`nemotron` 收到回饋後明確選擇不處理（「已經存在的警告，所以不動」），要等到 idle 的 synthetic 才修（第 5 節）。所以兩個事件要搭配：`execute.after` 即時提示、`experimental.idle` 當成「停下前的把關」。

## 5. 驗證 2：`experimental.idle` 加 `synthetic`

**做法**：idle 時對這個 session 編輯過的檔案再跑一次 devguard；有問題就 `await ctx.session.synthetic({ sessionID, text })`；外掛自己用 `Map<sessionID, count>` 計數，達到 2 次就不再送。

### 5.1 能讓模型修正後再停（同一次 `run` 內）

`big-pickle`，提示「把 `add` 改名為 `sum`，然後停下」：

```text
10:09:49.679Z execute.after  {"tool":"edit", ...}                       # 第一次 edit（只改名）
10:09:50.964Z devguard.run   {"status":1,"kept":2,...}                  # 有 2 個 finding
10:09:54.532Z idle           {"session":"ses_…","n":0,"background":[],…}
10:09:55.848Z devguard.run   {"status":1,"kept":2,...}
10:09:55.849Z idle.synthetic {"n":1}                                    # 送出 synthetic
10:10:06.003Z execute.after  {"tool":"edit","input":{…"newString":"export function sum(a: number, b: number) {\n  return a + b;\n}"}}   # 模型回去修
10:10:07.417Z devguard.run   {"status":1,"kept":0,...}                  # 0 個 finding
10:10:13.804Z idle           {"session":"ses_…","n":1,…}
10:10:15.196Z devguard.run   {"status":1,"kept":0,...}                  # 乾淨，不再送，session 結束
```

終端機輸出：`Fixed the reported devguard issues in bad.ts by removing the unused var … Devguard now exits with code 0.`

`deepseek-v4.1-flash-free` 與 `nemotron-3.5-super-vl-free` 也是同樣的流程：第一次 edit 後停下，idle 觸發 synthetic，模型再 edit 一次移除 `var unused = 1;`，第二次 idle 時乾淨而結束。完整 log 與輸出見第 9 節的步驟，原始碼見第 10 節。

### 5.2 外掛自己的次數上限有效

`big-pickle` 的第一次實測中，模型把 synthetic 當成可疑內容而**拒絕處理**（見 5.4），檔案一直不乾淨：

```text
10:07:46.051Z idle           {"n":0,…}
10:07:46.145Z idle.synthetic {"n":1}
10:08:13.739Z idle           {"n":1,…}
10:08:13.829Z idle.synthetic {"n":2}
10:08:18.051Z idle           {"n":2,…}      # 沒有第 3 個 synthetic，session 停下
```

`n >= MAX_BLOCKS (2)` 時外掛直接 `return`，session 正常停下，沒有無限迴圈。2.x 沒有 Claude Code 的 `stop_hook_active`，所以這個計數器必須由外掛自己維護。

### 5.3 中斷時的行為

用探針外掛在第一次 `edit` 後呼叫 `ctx.session.interrupt({ sessionID })`，同時註冊 `experimental.idle`（只寫 log）：

```text
10:12:42.835Z execute.after {"tool":"edit"}
10:12:42.835Z calling session.interrupt {}
10:12:42.837Z interrupt returned {"r":{"interrupted":true}}
10:12:43.014Z execute.after {"tool":"shell"}          # 被中斷的工具仍會觸發 execute.after
                                                        # 沒有任何 "IDLE FIRED"
```

`opencode run` 以 `Error: Session interrupted: user` 結束。**中斷後 `experimental.idle` 不會觸發**，與型別註解一致；因此使用者按 Esc／Ctrl+C 時不會被 devguard 擋下，這也是合理的行為。注意中斷後 `execute.after` 對被中斷的工具仍會執行。

沒有測：真實終端機的 Ctrl+C（`run` 在 `--standalone` 下整個程序結束，伺服器跟著結束，沒有可觀察的 idle）。

### 5.4 模型對 synthetic 的反應與措辭

- `big-pickle`（第一次、提示很特殊）把 synthetic 當成注入內容：「I'm not acting on that follow-up. It isn't a message from you — it's synthetic content generated by the local devguard prototype plugin.」並且拒絕照 devguard 輸出中的 `npm ci` 建議執行。
- `deepseek-v4.1-flash-free` 照做了，但也提到「that first 'fix them before stopping' message arrived formatted like tool output inside a user turn, and it contradicted your explicit … instruction」。
- 提示本身要求「改名後停下」時，synthetic 與使用者指示衝突，模型比較容易猶豫。實際使用時，使用者的提示通常不會說「不要修 lint」，衝突比較少，但**synthetic 的措辭要像一般的工具回報**，不要用命令句，也不要夾帶建議執行的指令。

## 6. 驗證 3：Windows 上啟動 `devguard`

**做法**：探針外掛（第 10.3 節）在 `setup` 中用各種方式執行 `--version`。結果（外掛的 `process.cwd()` 就是專案根目錄，與 `ctx.location.directory` 相同）：

| 項 | 方式 | 結果 |
|---|---|---|
| a | `spawnSync(<devguard.exe 絕對路徑>, …)` | ✅ `devguard 0.1.0` |
| b | `spawnSync("devguard", …)`（只靠 PATH，`%USERPROFILE%\.local\bin\devguard.exe`） | ✅ `devguard 0.3.1` |
| c | `spawnSync("node", ["…\\cli.ts", …])` | ✅ `devguard 0.6.1` |
| d | `spawnSync("…\\devguardcmd.cmd", …)`（**明確 `.cmd` 路徑，不開 shell**） | ❌ `EINVAL` |
| e | 同 d，加 `shell: true` | ✅ |
| f | `spawnSync("devguardcmd", …)`（`.cmd` 在 PATH 上，只給名稱，不開 shell） | ✅ |
| g | 同 f，加 `shell: true` | ✅ |
| i | `cwd: "C:/Windows"` | ✅ 子程序確實在該目錄 |
| j | `execFile(exe, …)`（非同步） | ✅ |
| k | `await Bun.$\`${EXE} --version\`.quiet().nothrow()` | ✅ exit 0 |
| l | `Bun.spawn([exe, "--version"], { stdout: "pipe" })` | ✅ |
| m | `ctx.shell` | 只有 `hook`（`create.before`，用來改**模型的 shell 工具**的指令），**沒有執行外部程式的介面** |

其他：

- `where devguard` → `%USERPROFILE%\.local\bin\devguard.exe`；`where devguard.cmd` 找不到。
- 外掛的 `process.env.PATH` 是使用者的完整 PATH（含 `C:\Program Files\nodejs`、Git），所以 `node`、`git`、`npm` 的解析和一般終端機相同。`where opencode` 找不到（桌面版指令是 `opencode-cli`）。
- 耗時：devguard 因缺 eslint 而很快失敗時 90–220 ms；實際執行 ESLint（`--only lint`）約 1.3–1.4 s／次。每次 edit 都跑一次是可以接受的，但連續多次 edit 會累加。

**實際回饋給模型**：第 4、5 節就是用 `spawnSync(<devguard.exe>, ["check", <絕對路徑>, "--only", "lint", "--format", "claude", "--cwd", <根目錄>])`，把輸出（過濾成只剩被編輯檔案的 finding）附加到 `result.content`，並在 idle 時送 synthetic。

**注意事項**：

1. `devguard check <檔案>` 的檔案參數**相對於程序的 cwd，不是 `--cwd`**（用 `--cwd` 搭配相對檔名會得到「不在專案目錄中」，exit 2）。外掛要把 `input.path` 用 `path.resolve(ctx.location.directory, input.path)` 轉成絕對路徑。
2. `edit` 的 `input.path` 可能是相對的（`bad.ts`），也可能是絕對的，兩種都在實測中出現。
3. `check <檔案>` 會連專案層級的 finding（設定檔、lockfile）一起回報；原型在外掛內用檔名過濾。產品實作要由 `devguard hook opencode-post-edit` 自己只回報該檔案的 finding（`src/hooks/claude.ts` 的 `checkFiles` 已經是這個邏輯）。
4. 探針用的 `.cmd` 是我另外建立的（內容是 `node …\cli.ts %*`），用來模擬 npm 的全域 shim；真正的 npm shim 沒有逐一測，但行為應與 d–g 相同。

## 7. 驗證 4、5：`.js` 與 `.ts`、載入失敗

**`.js` vs `.ts`**：同一個專案放四個外掛，同一次 `run` 全部載入：

```text
ts-import setup ok
ts-noimport setup ok
ts-import execute.after read
ts-noimport execute.after read
```

- `ts-noimport.ts`：有型別標註、`interface`、不 import 任何東西 → ✅。
- `ts-import.ts`：`import { Plugin } from "@opencode/plugin"` 加 `Plugin.define({...})`，專案**沒有** `node_modules/@opencode/plugin` → ✅（README 說明載入器把 `@opencode/plugin` 與 `effect` 解析到主程式自己的模組）。
- `.js`（第 10.1 節）→ ✅，行為與 `.ts` 相同。

所以產生的外掛用 `.js` 最簡單：不 import、沒有型別，不會被專案自己的 `tsc`／ESLint 的 TypeScript 規則誤抓（本次沒有專門驗證專案的 `tsc`／ESLint 是否會掃 `.opencode/`；`.ts` 版若沒有安裝 `@opencode/plugin`，型別檢查會找不到模組，這是推論，未實測）。

**載入失敗**（`--print-logs --log-level warn` 才看得到；沒帶這兩個旗標時輸出只有 `> build · big-pickle` 和模型回覆）：

| 外掛 | 伺服器 log（WARN） |
|---|---|
| 沒有 default export（1.x 風格的 `export const X = async ({client, $}) => …`） | `failed to load plugin … PluginModule.LoadError: Plugin must export a default definition with an id and an effect or setup function. (cause: SchemaError(Missing key at ["default"]))` |
| 語法錯誤 | `failed to load plugin … Die(AggregateError: 2 errors building "….js")` |
| `setup` 丟例外 | `failed to load plugin plugin.id=bad-throw cause="Cause([Die(Error: BOOM from setup)])"` |

三個壞外掛與兩個正常外掛、使用者的全域外掛同時載入，**壞的不影響其他外掛，`run` 也照常完成**。沒有記錄 `run` 的 exit code。啟動時每個外掛都有一行 `loading plugin id=… entrypoint=file:///…`（INFO）。因此：外掛壞掉時使用者不會被通知，devguard 的 `doctor` 如果要檢查外掛，不能靠 opencode 的輸出，只能檢查檔案存在與內容是否為 devguard 產生的版本。

## 8. 對 #232 的建議

**建議做**，理由：兩個事件（`execute.after`、`experimental.idle`）都實測可用，與 Claude Code 的 PostToolUse／Stop 對應得起來；Windows 上啟動 devguard 沒有障礙；3 個弱模型都能照回饋修正。

**建議的設計**

1. **產生 `.opencode/plugins/devguard.js`**（純 JS、不 import `@opencode/plugin`、不改 `opencode.json`），內容在 `check`／`fix` 時比對（屬於 `GENERATED` 類）。
2. **事件**：
   - `execute.after`：只處理會改檔案的工具（實測確認的只有 `edit`；`write`／`apply_patch`／`multiedit` 要在 #232 補測），`status === "completed"`；把 `input.path` 解析成絕對路徑；呼叫 `devguard hook opencode-post-edit <檔案…>`；有回饋時附加一個 `{type:"text"}` 到 `result.content`（`content` 若是字串就串接）。
   - `experimental.idle`：對本 session 編輯過的檔案呼叫 `devguard hook opencode-stop <檔案…>`；有問題就 `ctx.session.synthetic({ sessionID, text })`。`e.background` 不是空的時候先 `return`（官方說明 background 完成後會再喚醒一次）。
3. **迴圈防護**：每個 session 最多 2 次（可用常數），**狀態在外掛行程記憶體中**；乾淨時把計數歸零。沒有測的：外掛行程重啟後計數重置（一個 session 跨多次 `opencode` 啟動）。
4. **hook 介面**：檔案路徑當參數；stdout 是純文字回饋（重用 `claudeFeedback`，20 項、4,000 字元上限）；exit code 0 = 沒有問題，1 = 有問題；devguard 本身要只回報被編輯檔案的 finding。
5. **啟動方式**：`spawnSync("devguard", args, { cwd: root, encoding: "utf8", windowsHide: true, timeout })`（只靠 PATH，不要寫死路徑）。找不到時（`error.code === "ENOENT"`）要靜默略過並記一次 log，不能讓外掛丟例外；如果 PATH 上是 `.cmd` shim，需要 `shell: true` 的退路。**不要用明確 `.cmd` 路徑加不開 shell**。
6. **synthetic 的措辭**：像工具回報，不用命令句。例如：「devguard 在這個 session 編輯過的檔案中發現下列問題：…」。（原型建議不要附建議執行的指令；#232 決定保留每項的修正方式，見第 11.2 節。）
7. **環境檢查**（`doctor`）：外掛不存在或版本過舊時提示；opencode 偵測要考慮指令名是 `opencode-cli`（桌面版）或 `opencode`（npm），`where opencode` 在桌面版找不到。

**風險**

- `experimental.idle` 標為 Experimental，2.x 快速改版（11/17 是 2.3.0，12/10 已到 2.5.1）；介面可能變動。
- 載入失敗是靜默的（第 7 節），使用者不會知道防線失效；只能由 `doctor` 偵測。
- 附加到 `result.content` 的回饋使用者看不到，只有模型看得到；出問題時要靠 `devguard` 自己的輸出排查。
- 模型可能把 synthetic 當成可疑內容而不處理（第 5.4 節）；迴圈防護確保不會卡住，但防線的效果取決於模型。
- 每次 edit 約 1.3 s（ESLint）；大量連續編輯會變慢，可考慮在 idle 時一次檢查，而 `execute.after` 只做快速的檢查。
- 中斷不觸發 idle：使用者中斷後不會被擋下（符合預期，但要寫進文件）。
- 這份原型測的是 `opencode run`；TUI／桌面版的外掛載入與事件行為**沒有測**。

**沒有驗證**：`write`／`apply_patch`／`multiedit` 的工具名稱與 `input` 欄位、TUI／桌面版、多個 session 同時存在、subagent（`background` 的 `subagent`）、effect 版外掛介面、opencode 重啟後的狀態、真實 npm `.cmd` shim。

## 9. 重現步驟

1. 建測試專案（devguard repo 之外）：`git init`，放 `bad.ts`（`export function add(a: number, b: number) {\n  var unused = 1;\n  return a + b\n}`），`npm i -D eslint @eslint/js typescript typescript-eslint prettier vitest`，`devguard draft`、`devguard fix --yes`，補上 `eslint.config.js`、`vitest.config.ts`、`.gitignore`。
2. 把第 10.1 節的 `devguard.js` 放進 `.opencode/plugins/`；以環境變數 `OC_PROTO_DEVGUARD` 指向 devguard 執行檔、`OC_PROTO_LOG` 指向 log 檔。
3. 驗證 1／2：

   ```text
   opencode-cli run --standalone --auto -m opencode/big-pickle "In bad.ts, rename the function add to sum using the edit tool. Then stop."
   ```

   同樣的指令換成 `opencode/deepseek-v4.1-flash-free`、`opencode/nemotron-3.5-super-vl-free`。要驗證 1 的複述時，提示加上「quote verbatim the line of the edit tool output containing the token ZEBRA」。每次先還原 `bad.ts`。

4. 驗證 3：放第 10.3 節的探針，跑任意一次 `run`，看它寫的 log。
5. 驗證 2 的中斷：放第 10.4 節的探針（移走 `devguard.js`），提示要求先 edit 再執行一個 shell 指令。
6. 驗證 4／5：放第 10.5 節的四個外掛，加上 `--print-logs --log-level warn`。

## 10. 原型原始碼

> [!NOTE]
> 以下是實測使用的原始碼。實測時的路徑常數（log 檔、devguard 執行檔、探針的 log 目錄）是本機絕對路徑，這裡改成環境變數或相對路徑，其餘與實測相同。

### 10.1 `.opencode/plugins/devguard.js`（驗證 1、2、3）

```js
// Prototype: devguard opencode 2.x plugin (spike #230). Plain .js, no import of @opencode/plugin.
import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"

const LOG = process.env.OC_PROTO_LOG ?? "devguard-proto.log"
const DEVGUARD = process.env.OC_PROTO_DEVGUARD ?? "devguard"
const MAX_BLOCKS = Number(process.env.OC_PROTO_MAX_BLOCKS ?? 2)
const EDIT_TOOLS = new Set(["edit", "write", "apply_patch", "patch", "multiedit"])
const MARK = "ZEBRA-7Q3X"

const log = (...a) =>
  fs.appendFileSync(
    LOG,
    new Date().toISOString() + " " + a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ") + "\n",
  )

function runDevguard(root, files) {
  const t = Date.now()
  const r = spawnSync(DEVGUARD, ["check", ...files, "--only", "lint", "--format", "claude", "--cwd", root], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60000,
  })
  // Keep only findings about the touched files (the real hook would do this filtering in devguard itself).
  const names = files.map((f) => path.basename(f))
  const lines = ((r.stdout ?? "") + (r.stderr ?? "")).trim().split("\n")
  const keep = lines.filter((l) => l.startsWith("- ") && names.some((n) => l.includes(" " + n + ":")))
  log("devguard.run", { status: r.status, kept: keep.length, ms: Date.now() - t, error: r.error?.message, files })
  return { code: keep.length ? 1 : 0, text: keep.join("\n") }
}

export default {
  id: "devguard-proto",
  setup(ctx) {
    const root = ctx.location.directory
    const touched = new Map() // sessionID -> Set<file>
    const blocks = new Map() // sessionID -> count
    log("setup", { root, runtime: "bun " + process.versions.bun })

    ctx.tool.hook("execute.after", (e) => {
      log("execute.after", { tool: e.tool, status: e.status, input: e.input, session: e.sessionID })
      if (e.status !== "completed" || !EDIT_TOOLS.has(e.tool)) return
      const rel = e.input?.filePath ?? e.input?.path ?? e.input?.file_path
      if (!rel) return
      const abs = path.resolve(root, rel)
      if (!touched.has(e.sessionID)) touched.set(e.sessionID, new Set())
      touched.get(e.sessionID).add(abs)
      const { code, text } = runDevguard(root, [abs])
      const before = e.result.content
      const extra = `\n\n[${MARK}] devguard exit=${code}\n${text}`
      e.result.content = typeof before === "string" ? before + extra : [...(before ?? []), { type: "text", text: extra }]
      log("execute.after.mutated", { beforeType: typeof before, isArray: Array.isArray(before) })
    })

    ctx.session.hook("experimental.idle", async (e) => {
      const n = blocks.get(e.sessionID) ?? 0
      log("idle", { session: e.sessionID, n, background: e.background, touched: [...(touched.get(e.sessionID) ?? [])] })
      const files = [...(touched.get(e.sessionID) ?? [])]
      if (!files.length || n >= MAX_BLOCKS) return
      const { code, text } = runDevguard(root, files)
      if (code === 0) return
      blocks.set(e.sessionID, n + 1)
      log("idle.synthetic", { n: n + 1 })
      await ctx.session.synthetic({
        sessionID: e.sessionID,
        text: `[${MARK}-IDLE #${n + 1}] devguard still reports problems; fix them before stopping:\n${text}`,
      })
    })
  },
}
```

### 10.2 `.ts` 版（驗證 4）

`ts-noimport.ts`：

```ts
import fs from "node:fs"

const log = (m: string): void => fs.appendFileSync("ts.log", m + "\n")

interface Ctx {
  tool: { hook: (name: string, cb: (e: { tool: string }) => void) => unknown }
}

export default {
  id: "ts-noimport",
  setup(ctx: Ctx): void {
    log("ts-noimport setup ok")
    ctx.tool.hook("execute.after", (e) => log("ts-noimport execute.after " + e.tool))
  },
}
```

`ts-import.ts`：

```ts
import fs from "node:fs"
import { Plugin } from "@opencode/plugin"

const log = (m: string): void => fs.appendFileSync("ts.log", m + "\n")

export default Plugin.define({
  id: "ts-import",
  setup(ctx) {
    log("ts-import setup ok")
    ctx.tool.hook("execute.after", (e) => {
      log("ts-import execute.after " + e.tool)
    })
  },
})
```

### 10.3 `spawn-probe.js`（驗證 3）

```js
// Spike #230 item 3: how can a plugin launch an external program on Windows?
import fs from "node:fs"
import cp from "node:child_process"

const LOG = process.env.OC_PROBE_LOG ?? "spawn.log"
const log = (name, v) => fs.appendFileSync(LOG, name + " " + JSON.stringify(v) + "\n")
const EXE = process.env.OC_PROBE_EXE // absolute path of a devguard.exe
const CLI = process.env.OC_PROBE_CLI // absolute path of src/cli.ts
const BINCMD = process.env.OC_PROBE_BINCMD // directory holding devguardcmd.cmd (node <cli.ts> %*)

const brief = (r) => ({
  status: r.status,
  signal: r.signal,
  err: r.error ? r.error.code + ": " + r.error.message : undefined,
  out: String(r.stdout ?? "")
    .slice(0, 80)
    .replace(/\n/g, "|"),
  stderr: String(r.stderr ?? "")
    .slice(0, 120)
    .replace(/\n/g, "|"),
})

export default {
  id: "spawn-probe",
  async setup(ctx) {
    fs.writeFileSync(LOG, "")
    log("env", {
      cwd: process.cwd(),
      loc: ctx.location.directory,
      node: process.versions.node,
      bun: process.versions.bun,
      hasBun: typeof Bun,
    })
    log("a.exe-abs", brief(cp.spawnSync(EXE, ["--version"], { encoding: "utf8" })))
    log("b.bare-devguard", brief(cp.spawnSync("devguard", ["--version"], { encoding: "utf8" })))
    log("c.node-cli", brief(cp.spawnSync("node", [CLI, "--version"], { encoding: "utf8" })))
    log("d.cmd-noshell", brief(cp.spawnSync(BINCMD + "/devguardcmd.cmd", ["--version"], { encoding: "utf8" })))
    log(
      "e.cmd-shell",
      brief(cp.spawnSync(BINCMD + "/devguardcmd.cmd", ["--version"], { encoding: "utf8", shell: true })),
    )
    const env = { ...process.env, PATH: BINCMD + ";" + process.env.PATH }
    log("f.cmd-bare-path", brief(cp.spawnSync("devguardcmd", ["--version"], { encoding: "utf8", env })))
    log("g.cmd-bare-shell", brief(cp.spawnSync("devguardcmd", ["--version"], { encoding: "utf8", shell: true, env })))
    for (const n of ["devguard", "devguard.cmd", "devguard.exe"])
      log("h.where-" + n, brief(cp.spawnSync("where", [n], { encoding: "utf8" })))
    log(
      "i.cwd",
      brief(cp.spawnSync("node", ["-e", "console.log(process.cwd())"], { encoding: "utf8", cwd: "C:/Windows" })),
    )
    await new Promise((res) =>
      cp.execFile(EXE, ["--version"], { encoding: "utf8" }, (err, out) => {
        log("j.execFile", { err: err?.message, out })
        res()
      }),
    )
    try {
      const r = await Bun.$`${EXE} --version`.quiet().nothrow()
      log("k.Bun$", { code: r.exitCode, out: r.stdout.toString().slice(0, 80) })
    } catch (e) {
      log("k.Bun$", { threw: String(e) })
    }
    try {
      const p = Bun.spawn([EXE, "--version"], { stdout: "pipe" })
      log("l.Bun.spawn", { out: (await new Response(p.stdout).text()).slice(0, 80), code: await p.exited })
    } catch (e) {
      log("l.Bun.spawn", { threw: String(e) })
    }
    log("m.ctx.shell", { keys: Object.keys(ctx.shell), hookKeys: Object.keys(ctx.shell.hook ?? {}) })
  },
}
```

### 10.4 `interrupt-probe.js`（驗證 2 的中斷）

```js
// Spike #230 item 2c: does experimental.idle run after an interruption?
import fs from "node:fs"

const LOG = process.env.OC_PROBE_LOG ?? "interrupt.log"
const log = (m, v) => fs.appendFileSync(LOG, new Date().toISOString() + " " + m + " " + JSON.stringify(v ?? {}) + "\n")

export default {
  id: "interrupt-probe",
  setup(ctx) {
    let done = false
    ctx.tool.hook("execute.after", async (e) => {
      log("execute.after", { tool: e.tool })
      if (done || e.tool !== "edit") return
      done = true
      log("calling session.interrupt")
      try {
        const r = await ctx.session.interrupt({ sessionID: e.sessionID })
        log("interrupt returned", { r })
      } catch (err) {
        log("interrupt threw", { err: String(err) })
      }
    })
    ctx.session.hook("experimental.idle", async (e) => {
      log("IDLE FIRED", { session: e.sessionID })
    })
  },
}
```

### 10.5 載入失敗的三個外掛（驗證 5）

`bad-syntax.js`：

```js
export default {
  id: "bad-syntax",
  setup(ctx) {
    this is not javascript
  },
}
```

`bad-throw.js`：

```js
export default {
  id: "bad-throw",
  setup() {
    throw new Error("BOOM from setup")
  },
}
```

`bad-shape.js`（1.x 風格）：

```js
// v1-style export (1.x plugin shape): should not run on 2.x
export const V1Plugin = async ({ client, $ }) => ({
  "tool.execute.after": async () => {},
})
```

## 11. #232 實作後的實機補測

#232 實作外掛後，在 opencode 2.5.1（Windows 11，`opencode-cli run --standalone --auto`，免費模型 `deepseek-v4.1-flash-free`、`big-pickle`）補測原型沒驗證的項目。測試專案在 devguard repo 外（TypeScript 元件，`.devguard.yaml` 為 `team@1.4.0`，`bad.ts` 含 `var unused = 1;` 與少分號）；外掛是用這個分支的 `devguard install --yes` 產生的 `.opencode/plugins/devguard.js`；`devguard` 是 PATH 最前面的 shim（`devguard.cmd` 與無副檔名的 sh 版，都以 `node src/cli.ts` 執行這個分支）。

### 11.1 改檔工具的名稱與 `input` 欄位

用只記錄的探針外掛（`execute.after` 記工具名稱、`input`、`result` 的鍵，另外呼叫 `ctx.tool.list()`）取得：

| 工具 | `input` 欄位 | `result` | 會改檔 |
|---|---|---|---|
| `edit` | `path`、`oldString`、`newString`（`replaceAll` 為選用） | `output` 字串、`content` 陣列、`metadata.files` | 是 |
| `write` | `path`、`content` | `output` 字串、`content` 陣列（沒有 `metadata`） | 是 |
| `patch` | 沒有觀察到（見下） | — | 是：registry 中 `permission: "edit"`，說明是 `*** Begin Patch` 格式，標頭有 `*** Add File:`、`*** Update File:`、`*** Move to:`、`*** Delete File:` |
| `multiedit`、`apply_patch` | — | — | **2.5.1 沒有這兩個工具**：`ctx.tool.list()` 沒有，模型自述也沒有 |
| `read`、`glob`、`grep`、`shell`、`question`、`skill`、`subagent`、`webfetch` 等 | 不改檔 | | 否 |
| `execute`（code mode） | `code` | `metadata.toolCalls` | code mode 的目錄只有 automation、classify、媒體生成與 opencode 管理工具，**沒有任何檔案工具**；要求模型從 code mode 寫檔時，它回報辦不到 |

- `ctx.tool.list()` 回傳每個工具的 `{ name, id, options: { permission?, codemode }, description }`。`patch` 在 registry 中，但 `deepseek-v4.1-flash-free` 與 `big-pickle` 都沒有被提供這個工具（要求它們用 `patch` 時，一個回報沒有，另一個改用 shell 的 `patch` 指令）。推測是依模型而定（GPT 類模型用 patch），**未驗證**。所以外掛對 `patch` 只依 patch 文字的標頭解析，`input` 是字串、或任何字串欄位含 patch 文字都可以；只有單元測試。
- 路徑欄位實測都是 `path`；外掛同時接受 `filePath`、`file_path`。`path` 可能是相對路徑（`bad.ts`），外掛以 `ctx.location.directory` resolve。
- 透過 `shell` 改檔（shell 的 `patch` 指令、`sed` 等）不會被外掛追蹤：已知限制（SPEC §7.3）。

### 11.2 端對端：改出違規、收到回饋、idle 擋下、修正後停下

提示：`In bad.ts, rename the function add to sum using the edit tool.`，模型 `big-pickle`。輸出節錄（`opencode run` 預設輸出）：

```text
> build · big-pickle
← Edit bad.ts
-export function add(a: number, b: number) {
+export function sum(a: number, b: number) {
Renamed `add` to `sum` in `bad.ts` using the edit tool.

Note: `devguard check` reported 3 errors in `bad.ts` after the edit (unrelated to the rename): `no-var` and an unused variable on line 2, and a Prettier formatting issue on line 3. ...
> build · big-pickle                                  # idle 之後，synthetic 讓模型回來
$ npx devguard fix --code bad.ts                       # 模型自己試，跑到 npm 上不相干的套件（失敗）
$ node_modules/.bin/devguard fix --code bad.ts         # 失敗
← Edit bad.ts
-  var unused = 1;
-  return a + b
+  return a + b;
Fixed the reported issues in `bad.ts` (removed the unused `var` and corrected formatting/semicolon).
```

- 模型在第一次 edit 後就轉述了 devguard 的回報（錯誤數與規則名稱），代表附加到 `result.content` 的回饋進了模型。終端機的 diff 不含這段文字，與原型相同。
- 模型說完「改名完成」準備停下時，`experimental.idle` 觸發，外掛送出 synthetic，模型回頭修正；最後 `bad.ts` 乾淨。
- `write` 工具：提示 `Using the write tool, create new.ts with exactly this content: var a = 1;`（`deepseek-v4.1-flash-free`）。回饋附加在 `Created file successfully: new.ts` 之後，輸出中可以直接看到：

  ```text
  ← Write new.ts
  Created file successfully: new.ts

  devguard 檢查剛編輯的檔案，回報：
  devguard：2 個錯誤、0 個偏離、0 個提示
  - 錯誤 new.ts:1:1 Unexpected var, use let or const instead. [eslint/no-var]（修正：devguard fix --code new.ts）
  - 錯誤 new.ts:1:5 'a' is assigned a value but never used. [eslint/@typescript-eslint/no-unused-vars]（修正：依 ESLint 訊息手動修改）
  ```

  （`write` 的結果是 `content` 陣列，附加的文字會顯示在終端機；`edit` 的結果在終端機只顯示 diff。）使用者的指示明確要求保留 `var a = 1;`，模型選擇照使用者的指示，外掛擋了第 1、2 次後放行：模型自己說「This is the final devguard pass (2 of 2)」。
- 同樣地，`edit` 提示結尾寫了「Then stop.」時（`deepseek-v4.1-flash-free`），模型把 synthetic 視為與使用者指示衝突而不修正，外掛擋 2 次後放行：**2 次上限有效，沒有迴圈**。結論與原型第 5.4 節相同：防線的效果取決於模型，使用者的指示衝突時模型會選使用者的。
- **修正方式的取捨**：第 5.4 節的原型建議 synthetic 不要附建議執行的指令。#232 重用 `claudeFeedback`，每項都帶「（修正：…）」，例如 `devguard fix --code <檔案>`。端對端實測在含修正方式的情況下，`big-pickle` 仍照回饋修好 `bad.ts`，而且可自動修正的格式問題需要模型知道 `devguard fix --code` 才能自動修，因此決定保留（措辭仍像工具回報、不用命令句）。
- 記錄檔（`DEVGUARD_OPENCODE_LOG`）在這些正常的流程中沒有寫入。

### 11.3 PATH 上是舊版 devguard

PATH 上只有 0.3.1 的 `devguard.exe`（不認得 `opencode-*` hook）時，同樣用 `edit` 改 `other.ts`：session 照常完成，沒有任何異常輸出；記錄檔多了兩行：

```text
2026-12-11T10:46:31.578Z opencode-post-edit exited 2
2026-12-11T10:46:33.448Z opencode-stop exited 2
```

外掛在 hook 以 0、1 以外的碼結束時略過，只在記錄檔留下線索，不影響 session。

### 11.4 `spawnSync("devguard")` 與 `.cmd` shim

本次的 `devguard` 在 PATH 上有兩個檔：`devguard.cmd`（`@node …\src\cli.ts %*`）與無副檔名的 sh 版。opencode（Bun）內的 `spawnSync("devguard", …)` 成功執行，沒有走 `shell: true` 退路（記錄檔沒有寫入）。單元測試用真正的 Node `spawnSync` 驗證 Windows 上 PATH 只有 `devguard.cmd` 的情形：不開 shell 時找不到（`ENOENT`），外掛以 `shell: true` 重試成功。`shell: true` 時改傳單一命令字串，避免 Node 的 `DEP0190` 警告。

### 11.5 仍未驗證

TUI 與桌面版、多個 session 同時存在、subagent（`background` 非空時的 idle 行為只有單元測試）、`patch` 工具的 `input` 實際形狀、外掛行程重啟後的計數、真正的 npm `.cmd` shim 在 opencode 內啟動的行為（本次的 shim 是自己建的）、2.5.1 以外的 opencode 2.x 版本。
