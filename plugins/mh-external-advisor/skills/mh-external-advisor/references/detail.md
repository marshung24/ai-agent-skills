# mh-external-advisor 細節

> 本檔是**執行期**參考：呼叫、排查、寫諮詢 prompt 時查。
> 腳本內部行為、各家額度介面、底層 CLI 指令與設計取捨見 [docs/internals.md](../docs/internals.md)（維護用）。

## 清單腳本（getter / setter）

顧問清單分兩層：**支援**＝`scripts/` 下可執行的 `ask-*.sh`（檔案系統為單一事實來源）；**啟用**＝使用者寫進設定檔的清單。呼叫入口（使用者點名／自主諮詢）見 SKILL.md〈諮詢模式〉。

| 腳本 | 用途 | 結束碼 |
|------|------|--------|
| `advisor-list.sh` | 列出已啟用顧問及其呼叫式（各支的自述由 `ask-<ai>.sh --info` 提供，`{SELF}` 由 getter 換成絕對路徑） | 0 有已啟用顧問；4 尚未啟用；127 缺 `jq` |
| `advisor-set.sh` | 寫入啟用清單：`<ai>...` 覆寫、`--add`／`--remove`／`--clear` | 0 成功；2 參數錯誤（含不支援的顧問名——`--remove` 除外，見下）；127 缺 `jq` |

- 設定檔：`${XDG_CONFIG_HOME:-$HOME/.config}/mh-external-advisor/enabled.json`，格式 `{"version":1,"enabled":["codex",…]}`
- 檔案不存在、結構壞、清單為空**一律回 exit 4**——三者處置相同：請使用者重設
- `advisor-set.sh` **不可並行**（read-modify-write 無鎖，理由見 design.md §7）
- setter 驗「支援」但**不驗 CLI 是否已安裝**——啟用是宣告擁有／想用，未安裝由各 adapter 執行時以 exit 127 擋；在 setter 擋會讓「先設定、之後再裝」不可能

## 額度查詢

`advisor-quota.sh [<ai>...]`：查各顧問的訂閱額度餘量。可一次帶多支，無參數則查已啟用的全部；帶名稱時**只驗支援清單、不要求已啟用**（使用者明確點名者即查）。

| 結束碼 | 意義 |
|--------|------|
| 0 | 至少一支查得餘量 |
| 1 | 全數查不到或皆不支援 |
| 2 | 參數錯誤（名稱不在支援清單） |
| 4 | 尚未啟用任何顧問（僅無參數時） |
| 127 | 缺依賴（`jq` 或 GNU `timeout`／`gtimeout` 未安裝，或暫存目錄無法建立） |

- 單支失敗只在 stderr 印 `[warn]` 並續查其餘支，stdout 該支位置印「查詢失敗（詳見 stderr）」——一支查不到不影響其他支的結果
- 統一表述為**剩餘百分比**（codex／claude 原生給的是已用百分比，腳本換算）。窗口長度各家不同，**跨顧問不可直接比較**
- 標頭沿用 `ask-<ai>.sh --info` 的首行，顯示名不在本腳本另立一份

## 節流

每次諮詢在送出 prompt 前，由 `ask-*.sh` 內部扣一次漏桶額度。桶鍵為 `(呼叫端 agent 的 PID, lstart, scope, 顧問)`——每支顧問的訂閱獨立計算，互不排擠。

```
advisor-throttle.sh status  [--advisor <ai>] [--scope <scope>]   # 唯讀投影，不查網路、不改狀態
advisor-throttle.sh consume --advisor <ai> --scope <scope>       # 取用一次（adapter 內部使用）
advisor-throttle.sh reset   --advisor <ai> --scope <scope>|--all # 重置水位
advisor-usage.sh    [--advisor <ai>] [--scope <s>] [--since <d>] [--json]  # 用量診斷（唯讀）
```

| 結束碼 | 意義 |
|--------|------|
| 0 | 放行（`consume`）／查詢成功 |
| 1 | 執行失敗：身分解析、鎖逾時、狀態寫入失敗。**prompt 未送出** |
| 2 | 參數錯誤（含缺 `--scope`、未知 scope、不支援的顧問名） |
| 5 | 桶滿。**prompt 未送出**，stdout 的 JSON 含 `retry_after_seconds` |
| 127 | 缺 `jq` |

- `reset` 是**使用者的管理操作**：它清空硬性節流的水位。🚫 不得由自主流程呼叫——被擋下後自行 reset 等於節流不存在
- 身分解析失敗、鎖逾時一律 **fail closed**，且 🚫 不偽裝成桶滿（exit 5）——那會讓呼叫端誤以為等待即可
- **重試分兩層，各管各的**：同一次取用內的鎖競爭由 `bucket_lock()` 自行退讓（`mkdir` 搶鎖失敗即重試，上限 `lock_timeout_seconds`，期間回收 owner 已死的殘留鎖）；呼叫端只管跨呼叫的重送，且限判定仍成立、成因已確認排除。🚫 **不得以重跑 adapter 代替鎖等待**——那只是重開同一段等待，不會提高搶到鎖的機會
- 額度查不到時採**最保守的半速檔**：網路故障不得成為放寬節流的途徑。無額度介面的顧問（opencode）不算查不到：用基數速率、不印 `[warn]`——沒有介面是常態而非故障，且每次警告會讓 id 依有效判準一律作廢
- 狀態位於 `${XDG_STATE_HOME:-$HOME/.local/state}/mh-external-advisor/quota/`，是可丟棄的執行狀態，與 `enabled.json`（使用者意圖）分開放
- 用量記錄 `quota/usage.log` 為 JSONL 事件流，**不記 prompt 內容**，超過 1MB 輪替

### 設定檔

`${XDG_CONFIG_HOME:-$HOME/.config}/mh-external-advisor/throttle.json`，**缺檔即用內建預設**；`scopes.default` 為各 scope 共用值，個別 scope 可覆寫。

```json
{
  "version": 1,
  "scopes": {
    "default": { "capacity": 30, "cost": 7, "refill_seconds": 60 },
    "review":  { "refill_seconds": 90 }
  },
  "quota_thresholds": { "low_below": 40, "high_at": 70 },
  "quota_cache_ttl_seconds": 300,
  "quota_stale_max_seconds": 1800,
  "lock_timeout_seconds": 5,
  "gc_interval_seconds": 21600,
  "gc_max_age_seconds": 604800,
  "principal_names": ["claude", "codex", "opencode", "agy"]
}
```

內建預設：**容量 30、每次扣 7、每 60 秒回 1 單位**——即 4 次 burst，用完後每 7 分鐘回一次呼叫的量。每個欄位都必須是正整數，`0`、負數、小數一律**個別退回預設並警告**：設定寫錯不該讓所有諮詢停擺（`refill_seconds` 為 0 會讓恢復量算式除以零）。

`cost > capacity` 會讓該桶永遠取不到，兩者一併退回預設。這個檢查在 **`default` 與各 scope 覆寫兩層都做**——只驗 `default` 的話，單獨設 `review.capacity` 而 `cost` 沿用預設，該 scope 會每次都回 exit 5。**額度餘量只調恢復速率、不調容量**——剩餘 `<40%` 間隔加倍、`≥70%` 間隔減半；容量恆為政策上的 burst 上限，兩者一起放大會讓高餘量時的尖峰過度膨脹。

`principal_names` 決定水位算在誰頭上：節流走完整條祖先鏈，取最外層那個名字在這份清單內的程序——巢狀 agent 一律算在使用者實際啟動的那一支頭上；一個都沒中就退到該 UID 的共用桶（`consume` 時印 `[warn]`）。**用別的 agent CLI 跑本 skill 時把它的程序名加進來**，否則它會與同一使用者的其他呼叫端共用水位。值須為字串陣列，空陣列或不可解析時退回預設清單；規則與範例見 [docs/internals.md](../docs/internals.md)〈分桶身分怎麼取〉。

### 設定工具

`scripts/advisor-throttle-config.sh`，四個子命令：`show`（生效值與來源）、`check`（檢查並修復）、`set`／`unset`（改單一欄位或整個 scope）。結束碼：`0` 成功、`1` 執行失敗、`2` 參數錯誤、`127` 缺 `jq`。

**值域規則不在這支腳本裡**。合不合法一律把值餵給 reader（`load_throttle_config`／`scope_param`）判定，看它有沒有印 `[warn]`；自己寫一份必然與 reader 漂移，而漂移的後果是管理工具說合法、執行期卻退回預設。`set` 比較的是「改之前與改之後的警告差集」而非「改之後有沒有警告」——設定檔本來就有的問題不該讓這次改動背鍋，而單鍵隔離驗證也看不到 `cost`／`capacity` 之間的關係。

腳本內唯一回顯規則的地方是 **scope 層的 `cost > capacity`**：該檢查位在 `bucket_take` 而非任何 io 函式，不回顯就得讓管理工具走到節流的執行路徑才驗得到。

`check` 的修復邊界——**只動 reader 現在就已經在忽略或退回預設的欄位**，修完的節流行為與修之前完全相同，差別只有檔案變乾淨、每次呼叫的 `[warn]` 消失：

| 情況 | 處置 |
|------|------|
| 型別不是數字（`"cost": "7"`） | 移除。這是唯一不會被 reader 警告的失效——jq 的 `n(p; d)` 直接換成預設，無聲 |
| 值域不合法（reader 會 `[warn]`） | 移除 |
| 缺 `version` 戳記 | 補上 |
| 生效中的值與內建預設不同 | **只回報**。那是使用者刻意的覆寫，自動改等於趁安裝偷換政策 |
| `cost > capacity` | **只回報**。要捨棄哪一個屬使用者意圖 |
| 本工具不認得的欄位 | **只回報**。認不得可能是工具比 reader 舊或新，刪除不可逆 |

缺檔是合法狀態，`check` 回報後即結束、🚫 不順手建檔。設定檔不是合法 JSON 時不修復——結構讀不出來，改哪裡都是猜。有修改才寫檔，並留單一份 `.bak`。

`version` 是本工具寫入時蓋的 **schema 戳記**，供日後欄位改名時判斷要不要 migrate；reader 不讀它。

安裝流程末端會經 `scripts/post-install-check.sh` 呼叫 `check` 一次，機制見 [tools/README.md](https://github.com/marshung24/ai-agent-skills/blob/main/tools/README.md#安裝後自檢)〈安裝後自檢〉。

## 輸出契約

四支腳本對呼叫端暴露一致介面（內部實作各異；agy 與「id 缺失」為明示例外）：

| 項目 | 內容 |
|------|------|
| stdout | AI 回覆純文字；成功且取得 id 時最後一行為 `[External Advisor <AI名> session_id: <id>]`（AI 名＝codex/claude/opencode/agy），未取得 id 時該行缺席（stderr 印 `[warn]`） |
| stderr | 警告／錯誤（含失敗時的診斷。四支一律 **byte 設限**，且**能解析時只印錯誤欄位與事件型別序列、不倒 stdout 原文**：NDJSON／單行 JSON 的一「行」可含整段回覆，以行設限等於不設限，會讓回覆滲進呼叫端的錯誤日誌。僅在 stdout 無法解析為該 CLI 的預期格式時才 byte 設限印出原文——此時它已不是正常回覆載體，而診斷正需要看見它。見 [docs/internals.md](../docs/internals.md)〈底層指令〉） |
| exit 0 | 成功 |
| exit 2 | 參數錯誤（缺 prompt、`-r` 的 id 為空字串等——空 id 常見於上一輪擷取失敗，若放行會靜默開新重送，故必擋） |
| exit 5 | 節流擋下：該 scope 的桶已空，**prompt 未送出**。stdout 為 JSON，含 `retry_after_seconds` |
| exit 6 | 節流檢查本身失敗（鎖逾時、桶狀態或身分解析），adapter 在啟動顧問 CLI 前退出，**prompt 未送出**。無 `retry_after_seconds`——鎖何時釋放算不出來，🚫 不得比照 exit 5 定一個等待秒數 |
| exit 3 | resume 失敗。涵蓋範圍：codex/claude＝resume 路徑上 CLI 任何非零結束（含 id 失效與暫時性錯誤，看 stderr 區分；此時 **prompt 已送出**，CLI 已跑過才判定失敗）；opencode＝前置檢查查無該 session（**prompt 未送出、未扣桶**），或 resume 路徑上 CLI 非零結束（**prompt 已送出**）；agy＝id 不存在（前置檢查，**prompt 未送出**），或 agy 未接上該段而另開新對話（事後比對回傳 id；此時 **prompt 已執行**、回覆不輸出，stderr 給新 id）。**有效但屬別段的 id 皆無法偵測**，會靜默接錯脈絡（防範靠呼叫端簿記，見 SKILL.md 的多段並存規則） |
| exit 1 | 執行失敗：無回覆，或有回覆但不可採信（claude＝`is_error=true` 時錯誤文字不當回覆輸出；agy＝CLI 非零結束、輸出非合法 JSON、`status` 非 `SUCCESS`，或 `status=SUCCESS` 但 `.response` 為空，失敗原因見 stdout 的 `.error`）。**可能已產生部分副作用**，重送前先評估——節流檢查失敗不歸這裡，那是 exit 6，只有它保證未送出 |
| exit 127 | 缺依賴（CLI 未安裝或缺 `jq`；opencode 另含「能力查詢失敗」與「偵測不到免互動旗標」——旗標名版本相依，見 [docs/internals.md](../docs/internals.md)〈底層指令〉）。四支的依賴與能力檢查都在扣桶之前，**prompt 未送出且未扣桶** |

- 輸出末行標記前一律先驗 id 格式，不合格即**視同未取得 id**（清空改印 `[warn]`，不輸出不可信的 id）：agy 用 `^[A-Za-z0-9-]+$`（其 id 會拼進 `brain/<id>` 路徑做 resume 前置檢查，須防路徑蒙混）；codex/claude/opencode 用 `^[[:graph:]]+$`（id 直接取自各 CLI 的 JSON 欄位，只擋會撐破末行契約的空白與控制字元，過嚴會在上游改格式時誤殺）
- 成功但未取得 id 時：stdout 無 `[External Advisor ...]` 行，stderr 印 `[warn] 未取得 session_id…，本段對話無法延續`——呼叫端據此得知不可延續。**判斷一律認 `[warn]` 前綴，勿比對全文**：括號內的補充說明各腳本不同（如 agy 會註明是 `conversation_id` 格式不合法）。
- **對外一律稱 `session_id`**（參數、警語、輸出行皆同）；各 CLI 內部的真實名稱（codex＝thread_id、agy＝conversation id）只在 [docs/internals.md](../docs/internals.md)〈底層指令〉表出現。

擷取 id 範例：

```bash
err=$(mktemp)
ai=codex   # 本次受詢的顧問名（codex/claude/opencode/agy），同時決定腳本與比對字樣
out=$(scripts/ask-"$ai".sh --scope explore "問題" 2>"$err")
rc=$?
# 先 tail -n1 只看最後一行再比對——回覆內容本身可能引用同格式字樣（如請顧問
# review 本 skill 時），逐行比對會誤抓出多筆
# 顧問名用 $ai 綁定本次受詢的 CLI，不可寫 .*——多顧問並用時 .* 會把別支顧問的
# id 也視為合法，交叉歸屬到錯誤的對話段
id=$(printf '%s' "$out" | tail -n1 | sed -n "s/^\[External Advisor $ai session_id: \(..*\)\]\$/\1/p")
# 契約警告一律認行首，不比對全文——CLI 診斷訊息中段可能夾帶 [warn] 字樣
grep -q '^\[warn\]' "$err" && id=""
[ "$rc" -eq 0 ] && [ -n "$id" ] && scripts/ask-"$ai".sh --scope explore -r "$id" "追問"
rm -f "$err"
```

## 參數

```
ask-<ai>.sh --scope <explore|unblock|review> [-r <session_id>] [--] "<prompt>"
ask-<ai>.sh --info                               # 印自述（供 getter 組裝清單）
```

- `--scope`：**必填**，節流用（見〈節流〉）。缺它 exit 2；`--` 之後不再解析，prompt 內容不會被誤吃
- `-r <id>`：延續指定對話；省略則開新
- `--info`：置於 getopts 與依賴檢查之前——長選項會讓 getopts 落入錯誤分支，且 CLI 未安裝時仍須印得出自述
- `<prompt>`：命令列參數優先；無參數時僅在 stdin 非 TTY 才讀（互動誤用不會掛住）
- **prompt 以 `-` 開頭時必加 `--`**（結束腳本自身的選項解析，四支皆適用）：`ask-codex.sh --scope explore -- "-r 是什麼？"`；走 stdin 則無此問題
- **agy 特例**：agy 對無效 id 會靜默開新對話且結束碼仍為 0，故 resume 設兩道防線——送出前檢查 `~/.gemini/antigravity-cli/brain/<id>` 目錄存在（不存在即 exit 3，prompt 未送出），送出後比對回傳的 `conversation_id` 是否等於傳入 id（不等即 exit 3 且不輸出回覆）。前置檢查僅在能確認 `brain/` 為單層 UUID 目錄結構時才擋；無法確認（路徑不存在、為空、或改為分層存放）即放行、僅靠事後比對，此時 stderr 印 `[note]` 且 **exit 3 不再保證 prompt 未送出**。

## resume 失敗行為

帶 `-r <id>` 但延續失敗（id 失效等）時，腳本 **exit 3 並停止，不自動改開新對話重送**。呼叫端應先看 stderr：若是暫時性錯誤（網路/CLI 問題），同 id 重試即可、別急著放棄該段；確認 id 確實失效且 prompt 無重複執行疑慮後，再不帶 `-r` 重送開新。

**opencode 例外**：2.x 的 `--session` 對不存在的 id 會靜默開新，故送出前先以 `opencode session export <id>` 確認存在，查無即 exit 3（prompt 未送出）。

**agy 例外**（同 exit code 表）：agy 的 exit 3 涵蓋「前置檢查 id 不存在」與「事後比對發現另開新對話」兩種；其餘執行失敗一律 exit 1。事後比對是直接核對 agy 回傳的 id，故 agy 對「resume 未接上」的偵測比 codex/claude（僅靠非零結束碼）確實。

## 送出 prompt 的實務

硬規則在 SKILL.md（副作用權限、預設背景）；以下是需要判斷、失效可逆的部分，不佔每次載入的篇幅。

- **範圍怎麼給**：拆成兩個獨立問題——「**必查集合**是否明確」（哪些檔案／變更必須逐一覆蓋）與「**證據邊界**是否封閉」（顧問能否看清單外的資料來判斷這些檔案）。指定 PR 或目錄通常只有前者明確，後者並不封閉：正確 review 往往仍需看呼叫端、測試、歷史與規範
- 附檔案清單時**必須寫明「清單是最低覆蓋集合，不是探索上限」**——顧問會把清單當查核表，優先逐項覆蓋，較少質疑有沒有第 N+1 個檔案，也較少去翻 git history、鄰近模組與專案慣例；清單還會先吃掉時間與 token 預算，壓縮自主探索
- **要它找盲點或診斷成因時不附清單**，只給起點與問題。清單等於把呼叫端的假設偷渡進去，顧問照著既定的圈找，回來的還是呼叫端自己的視角
- 絕對路徑提升的是**定位確定性，不是結果可重現性**——檔案內容在兩次諮詢間會變；要可重現須給 commit、diff base 或內容快照
- **要求標示證據等級**：請顧問把未實際執行的結論標為推論、不得稱為實測。與接收端硬規則不重複——這條降低錯誤率（避免它拿虛構實測當前提往下推、把靜態推論包裝成「已驗證」），接收端那條限制損害
- **最值得提供的前置資訊**是顧問無法自行推知的：要裁決的具體問題與成功條件、必查集合是最低還是封閉、PR 的 base/head 或未提交變更範圍、SSOT 與規範衝突時的優先序、使用者明定的限制、repo 外的背景事實、以及「要它獨立探索還是驗證某個具體假設」。檔案數與行數統計則幾乎沒有價值

## 背景執行與並行

- 背景執行為預設（SKILL.md 硬規則）。核心不變量：**每個背景呼叫獨立保存「顧問／主題／程序身分／stdout／stderr／exit code」，完成後才解析，且只回收一次**
- **每個呼叫的輸出必須獨立回收**（各自導向獨立檔案逐一解析，不可混流）——多個背景輸出交錯會讓 id 對應錯亂
- 背景執行的其他失效模式：**完成前搶讀**（拿到半截 stdout 或尚未寫出的末行 id）；**exit code 遺失**（只存輸出不存結束碼，把「有文字但 exit 1」誤當成功）；**stdout/stderr 合流**（`[warn]` 判不出來，會誤存不可用的 id）；**重複啟動**（誤以為沒送出而重送，prompt 若含副作用即重複執行）；**回收順序誤配**（完成順序不等於送出順序，不可用「第一個回來的」對應「第一個送出的」）；**環境漂移**（等待期間工作樹被其他工作改動，顧問看到的不是送出當下的狀態）；**取消不等於未執行**（終止本地 wrapper 時遠端可能已收到 prompt、副作用可能已發生）
- **多顧問並行的前提**：任務唯讀或各顧問副作用範圍互相隔離、看到同一個工作樹狀態、資源與服務限額容許。只有 id 擷取可並行，不代表任務本身可安全並行
- **交叉驗證要並行，不要序列**：目標是取得互相獨立的第一輪意見時，同一份自包含 prompt 並行送出、互不揭露答案。序列即使不轉述前一份答案，呼叫端已看過，會無意識修改後續 prompt、補資料或改變提問重點（實驗者偏誤）；轉述前一份答案則根本不是交叉驗證，而是 critique／辯論，屬第二輪的事

## 疑難排解

| 症狀 | 檢查 |
|------|------|
| 額度查詢回「查詢失敗」 | 看 stderr 的 `[warn]`：CLI 未安裝、未登入，或該版本已改變 `/usage`／app-server 行為（腳本會擋下不可信的回覆，不會把模型編的說法當額度） |
| exit 4（`advisor-list.sh`） | 尚未啟用任何顧問——請使用者跑 `advisor-set.sh <ai>...`。設定檔不存在、格式污損、清單為空皆回此碼；污損時 stderr 另有 `[warn]` |
| exit 127 | 對應 CLI 或 `jq` 未安裝／不在 PATH（`advisor-quota.sh` 另需 GNU `timeout`／`gtimeout`）；opencode 另可能是 `run --help` 執行失敗（CLI 損壞／環境異常）或免互動旗標偵測失敗（升版更名），以 `opencode run --help` 確認 |
| exit 3 | 看 stderr 區分：暫時性錯誤 → 同 id 重試；id 確實失效 → 確認無重複執行疑慮後不帶 `-r` 重送 |
| 無回覆、exit 1 | 看 stderr 印的錯誤訊息與事件序列（stdout 原文僅在無法解析時才 byte 設限印出）；確認 CLI 已登入 |
| resume 沒記得前文 | 確認帶的 `-r <id>` 是上一次輸出末行那個 id |
| resume 接到不相干脈絡 | 用了「有效但屬別段」的 id（script 偵測不到）；不確定歸屬就別延續，開新並附齊背景 |
| stdout 沒有 session_id 行 | 見 stderr 的 `[warn]`——本段對話無法延續 |
| 長時間無輸出（掛住） | 底層 CLI 網路停滯或卡死；wrapper 無 timeout，逾時由呼叫端管理。強殺後注意：prompt 可能已部分執行、id 未回收——重送前依「resume 失敗行為」的重複執行判準評估 |
