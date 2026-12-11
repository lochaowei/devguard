# `devguard baseline`

記錄專案**目前已有的程式碼違規**，之後 `check`、git hook、Claude hook、CI 只擋**新增**的違規。修掉的違規從快照移除，違規數只能減少、不能增加。ESLint 的 bulk suppressions、detekt、PHPStan 的 baseline 都是這種做法。

這和 [`legacy@1.0.0`](Language-Standards.md) 不同，兩者可以同時使用：

- `legacy@1.0.0` 放寬**標準本身**，作用於整個專案（例如覆蓋率 0、複雜度 20/25）。
- 違規基線不改變標準，只是讓已記錄的違規暫時不擋。

規格見 [SPEC §7.5](../../SPEC.md)。

---

## 用法與旗標

```text
devguard baseline [--reset] [--yes] [--cwd <dir>]
```

| 旗標 | 作用 |
|---|---|
| `--reset` | 重新產生整份基線，可以接受新違規 |
| `--yes` | 不詢問，預覽後直接套用 |
| `--cwd <dir>` | 專案根目錄 |

指令不接受檔案參數；給了會以 exit `2` 結束。

## 檔案

repo 根目錄的 `.devguard-baseline.json`，**要提交進版控**：

```json
{
  "version": 1,
  "createdBy": "devguard 0.7.0",
  "entries": {
    "app/old_service.py": { "mypy/arg-type": 2 },
    "src/legacy/order.ts": { "eslint/complexity": 3, "tsc/TS2345": 1 }
  }
}
```

key 依路徑、rule 排序，沒有時間戳記，所以沒有變化時不會產生 diff。縮減時保留原本的 `createdBy`。

## 哪些違規可以放進基線

| 可以 | 不可以 |
|---|---|
| 程式碼層、有 `file` 的**錯誤**：ESLint、Ruff、golangci-lint、PMD、Biome 的 lint，tsc、mypy、pyright 的型別檢查，複雜度 | 格式類（`*/format`、`golangci-lint/fmt`）：`fix --code` 可以全部修正 |
| | `code/tool-failed`：工具執行失敗不是違規 |
| | 沒有 `file` 的 finding，例如 `tsc` 的全域錯誤 |
| | 設定、一致性、環境層：用 [`fix`](Command-fix.md) 或宣告偏離處理 |
| | 測試失敗與覆蓋率：用 `legacy` 或宣告偏離 |

## 比對方式

key 是**檔案路徑（相對 repo 根目錄、`/` 分隔，Windows 的 `\` 會先正規化）+ rule**，每個 key 記錄數量。不用行號（程式碼移動時會變），也不用訊息（複雜度從 23 變 24，仍是同一筆違規）。

| 情況 | 結果 |
|---|---|
| 實際數量 ≤ 基線數量 | 全部是既有違規：等級改為**提示**，訊息前加「（違規基線）」，rule 不變。不是偏離，所以 `--strict` 不受影響 |
| 實際數量 > 基線數量 | 該 key 的**每一筆**都維持錯誤（沒有行號，分不出哪幾筆是新的），訊息附上「基線記錄 N 筆，目前 M 筆」 |
| key 不在基線內 | 一般錯誤 |

已知的取捨：同一檔案修掉一筆某規則的違規、又新增一筆同規則的違規，不會被發現。

只檢查部分檔案時（`check --staged`、指定檔案、Claude hook），只比對這些檔案的 key。

## 指令的行為

| 狀況 | 行為 |
|---|---|
| 沒有基線檔 | 執行 `check --full` 的程式碼檢查（不跑測試），把符合範圍的錯誤寫成基線檔。沒有可記錄的違規時不產生檔案，exit `0` |
| 已有基線檔 | 只**縮減**：已修掉的違規數量調低，數量為 0 的 key 移除。**不會加入新違規** |
| `--reset` | 重新產生整份基線，可以接受新違規。預覽列出新增（`+`）與增加（`~`）的 key，讓 review PR 的人看得到 |
| 基線檔無法使用 | 不加 `--reset` 時印出原因並 exit `1`；加 `--reset` 重新產生 |
| 有檢查工具沒有成功執行，或宣告無法讀取 | 不寫入，exit `1`：用不完整的結果會清掉既有項目 |

互動規則與 exit code 同 [`fix`](Command-fix.md#互動規則)：互動式終端機預覽後詢問；`--yes` 直接套用；非互動環境沒有 `--yes` 只預覽並 exit `1`；已是最新時 exit `0` 且不寫檔。

預覽範例：

```text
將縮減 .devguard-baseline.json：
  - src/legacy/order.ts  eslint/complexity  3 → 2
  - app/old_service.py  mypy/arg-type  2 → 0
```

## 檢查時的行為

所有執行程式碼檢查的指令都會套用基線：`check`（含 `--staged`、指定檔案、`--full`）、`doctor`、`hook git-pre-commit`、`hook claude-post-edit`／`claude-stop`、`hook opencode-post-edit`／`opencode-stop`、`fix --code` 的檢查。`hook git-pre-push` 只跑測試與覆蓋率，不受影響。

| 規則 | 等級 | 說明 |
|---|---|---|
| `baseline/stale` | 提示 | 只在完整檢查（`check`、`check --full`、`doctor`，不指定檔案、不加 `--only`）時：某個 key 的實際數量少於基線，或檔案已不存在。`fix` 欄位是 `devguard baseline`。檢查本身不寫檔 |
| `baseline/invalid` | 錯誤（設定層） | 基線檔不是有效的 JSON、`version` 不是 `1`，或 `entries` 格式不對。其他檢查照常執行，但不套用基線；Claude hook 不回報它 |

輸出格式：`json` 的基線內 finding 有 `"baselined": true`；`sarif` 的 result 有 `baselineState`（基線內 `unchanged`，其餘 `new`）；`claude` 不列基線內的 finding，避免 20 項上限被既有違規占滿；`vscode` 為 hint。見 [CLI-Reference](CLI-Reference.md#輸出格式--format)。

## 另見

- [`check`](Command-check.md)：套用基線的檢查
- [`fix`](Command-fix.md)：修正格式與可自動修正的 lint
- [`draft`](Command-draft.md)：結尾會提示可以執行 `devguard baseline`
