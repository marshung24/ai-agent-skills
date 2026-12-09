#!/usr/bin/env bash
# ask-opencode.sh — 詢問 Opencode（非互動），以 session_id 明確延續同一段對話
#
# 用途：讓呼叫端 AI 把 Opencode 當顧問諮詢，並在同一任務內延續前文。
#       採「明確 session_id」而非 `--continue`：id 由呼叫端保存在自身對話脈絡中，
#       天然綁定「這個任務」，不會誤接到最近一段無關 session。
#
# I/O：
#   輸入  ─ prompt：由參數（優先）或 stdin 傳入
#           -r <session_id>：要延續的 Opencode session（省略則開新對話）
#   輸出  ─ stdout：Opencode 回覆文字；最後一行 `[External Advisor opencode session_id: <id>]`（供下次 -r 延續）
#   結束碼─ 0 成功；2 參數錯誤；3 resume 失敗（查無 session 時 prompt 未送出）；1 執行失敗（無回覆或回覆不可採信，
#           可能已有部分副作用）；5 節流擋下（prompt 未送出）；
#           6 節流檢查失敗（prompt 未送出）；
#           127 缺依賴（CLI/jq 未安裝、能力查詢失敗，或偵測不到免互動旗標）
#
# 用法：
#   ask-opencode.sh --scope explore "問題"                      # 開新 session
#   ask-opencode.sh --scope unblock -r <session_id> "追問"       # 延續指定 session
#   echo "很長的問題" | ask-opencode.sh --scope unblock -r <id>  # prompt 走 stdin，免引號轉義
#   ask-opencode.sh --scope explore -- "-開頭的問題"             # prompt 以 - 開頭時，加 -- 結束選項解析

# 不用 set -e：需自行分流處理各執行失敗情境，不可讓非零結束碼直接中止
set -uo pipefail

# ── 自述（供 advisor-list.sh 組裝清單）──
# 必須擺在 getopts 與依賴檢查之前：getopts 不認識長選項會落入錯誤分支 exit 2，
# 而 CLI 未安裝時也該印得出自述（清單要能列出「已啟用但尚未安裝」的顧問）
# {SELF} 由 advisor-list.sh 替換為本腳本絕對路徑
if [ "${1:-}" = "--info" ]; then
  cat <<'EOF'
opencode｜Opencode
  開新：{SELF} --scope <explore|unblock|review> "問題"
  延續：{SELF} --scope <explore|unblock|review> -r <session_id> "追問"
EOF
  exit 0
fi

# 路徑自解析：以腳本自身位置為準，不信任 cwd
SCRIPTS_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/usage-log.sh
. "$SCRIPTS_DIR/lib/usage-log.sh"

# ── 前置檢查：依賴不存在時立即明確報錯 ──
command -v opencode >/dev/null || { echo "錯誤：找不到 opencode CLI，請先安裝並登入" >&2; exit 127; }
command -v jq       >/dev/null || { echo "錯誤：找不到 jq（解析輸出需要）" >&2; exit 127; }

# ── 參數解析：-r <session_id> 為可選的延續目標 ──
RESUME=""
# ── --scope：節流用，必填。getopts 不認長選項，先摘出來 ──
SCOPE=""
_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --) while [ $# -gt 0 ]; do _ARGS+=("$1"); shift; done; break ;;
    --scope) SCOPE="${2:-}"
             [ -n "$SCOPE" ] || { echo "錯誤：--scope 缺值（explore|unblock|review）" >&2; exit 2; }
             shift 2 ;;
    *) _ARGS+=("$1"); shift ;;
  esac
done
# 空陣列用 "${arr[@]:-}" 會展開成一個空字串參數，改用 + 形式
set -- ${_ARGS[@]+"${_ARGS[@]}"}

while getopts "r:" opt; do
  case "$opt" in
    r) RESUME="$OPTARG"
       # 空字串 id 必擋：呼叫端最常見寫法是 -r "$id"，id 擷取失敗時 $id 為空——
       # 若放行會靜默改走「開新對話」路徑重送 prompt，繞過 resume 失敗防線（重複執行風險）
       [ -n "$RESUME" ] || { echo "錯誤：-r 的 id 不可為空（上一輪 id 擷取可能失敗，請先檢查）" >&2; exit 2; } ;;
    *) echo "用法: $0 [-r <session_id>] [--] \"<prompt>\"" >&2; exit 2 ;;
  esac
done
shift $((OPTIND - 1))

# ── 取得 prompt：命令列參數優先；無參數時僅在 stdin 非 TTY 才讀（避免互動誤用時掛住）──
PROMPT="$*"
if [ -z "$PROMPT" ] && [ ! -t 0 ]; then PROMPT="$(cat)"; fi
[ -n "$PROMPT" ] || { echo "錯誤：缺少 prompt（參數或 stdin 傳入）" >&2; exit 2; }
# 參數錯誤（exit 2）一律先於能力查詢與扣桶，與其他三支一致
[ -n "$SCOPE" ] || { echo "錯誤：缺少 --scope（explore|unblock|review）" >&2; exit 2; }

# 失敗診斷的上限：stderr 診斷一律 byte 設限，事件序列另以則數設限
DIAG_BYTES=800
DIAG_EVENTS=20

# ── 共用旗標：自動核可權限（本環境定位為外部沙箱）、輸出 NDJSON 事件流 ──
# DECISION: 未採 hardcode 旗標名，因公開名依版本更名，偵測才能在送出前失敗
# 擺在扣桶前：能力不成立就送不出去，先扣桶等於拿額度換一個必然失敗的呼叫
# 順序跟隨 help 中的公開名（--auto 在前），兩者皆用邊界比對：子字串比對會誤中 --autoupdate，
# 也會在 help 說明文字提及舊名時選到即將消失的別名
if ! RUN_HELP="$(opencode run --help 2>&1)"; then
  { echo "錯誤：無法查詢 opencode 能力（opencode run --help 執行失敗），CLI 可能損壞或環境異常。輸出末 ${DIAG_BYTES} bytes："
    printf '%s\n' "$RUN_HELP" | tail -c "$DIAG_BYTES"; } >&2
  exit 127
fi
if grep -qE -- '(^|[[:space:]])--auto([[:space:]=,]|$)' <<<"$RUN_HELP"; then
  AUTO_FLAG="--auto"
elif grep -qE -- '(^|[[:space:]])--dangerously-skip-permissions([[:space:]=,]|$)' <<<"$RUN_HELP"; then
  AUTO_FLAG="--dangerously-skip-permissions"
else
  echo "錯誤：偵測不到 opencode 的免互動核可旗標（--auto / --dangerously-skip-permissions），版本可能又更名，請以 opencode run --help 確認" >&2
  exit 127
fi
COMMON=(run "$AUTO_FLAG" --format json)

# ── resume 前置檢查：id 不存在即停，prompt 未送出、未扣桶 ──
# 2.x 的 `run --session` 對不存在的 id 會以該 id 靜默開新 session，事後無從分辨是否接上前文
if [ -n "$RESUME" ] && ! EXPORT_ERR="$(opencode session export "$RESUME" 2>&1 >/dev/null </dev/null)"; then
  { echo "錯誤：resume 失敗（opencode 查無此 session 或查詢失敗），prompt 未送出。確認無重複執行疑慮後，可不帶 -r 重送以開新對話。"
    printf '%s\n' "$EXPORT_ERR" | tail -c "$DIAG_BYTES"; } >&2
  exit 3
fi

# ── 節流：扣桶成功才送出 ──
# 嵌在 adapter 內部而非交由呼叫端自行呼叫——由呼叫端決定要不要節流，等於沒有節流。
# 任何失敗一律不送出：fail open 會讓環境差異成為繞過節流的途徑
# invocation_id 在扣桶前產生：扣桶決策與最終結果要靠它配對，並行時用時間或 PID 配不起來
USAGE_INVOCATION_ID="$(usage_new_invocation_id)"
THROTTLE_OUT="$("$SCRIPTS_DIR/advisor-throttle.sh" consume --advisor opencode --scope "$SCOPE" \
  --source adapter --invocation-id "$USAGE_INVOCATION_ID")"
case $? in
  0) ;;
  5) printf '%s\n' "$THROTTLE_OUT"
     # 呼叫端最需要知道的是「要不要重送」——訊息不講，它得去翻文件才敢判斷
     echo "錯誤：節流額度用盡，prompt 未送出（可安全重試）" >&2; exit 5 ;;
  *) echo "錯誤：節流檢查失敗，prompt 未送出" >&2; exit 6 ;;
esac

# 暫存 stdout / stderr：stdout 供解析，stderr 供失敗診斷（不吞掉）
LOG="$(mktemp)"; ERR="$(mktemp)"
# 結束事件掛在 trap：中途 exit 的路徑太多（CLI 失敗、resume 失效、解析失敗），逐條補必漏
trap 'usage_call_finished "$?"; rm -f "$LOG" "$ERR"' EXIT

# 到這裡才算「即將把 prompt 交給顧問 CLI」——扣桶成功不等於送出，兩者中間還會失敗
usage_call_attempted opencode "$([ -n "$RESUME" ] && echo resume || echo new)"

# 失敗診斷：opencode 把錯誤原因放在 stdout 的 error 事件（實測 1.18.18／2.4.6，stderr 可能全空），
# 故印錯誤訊息 + 事件型別序列 + stderr。不倒 stdout 原文——NDJSON 一則事件即一行，
# 而 text 事件內含回覆片段，以「行」設限等於不設限，回覆會滲進呼叫端的錯誤日誌
diag() {
  local msg types
  msg="$(jq -Rrs 'split("\n") | map(fromjson? // empty)
    | map(select(.type=="error") | .error | .data.message // .message // .name // empty)
    | last // empty' "$LOG" 2>/dev/null)"
  [ -n "$msg" ] && { printf 'opencode 錯誤事件（首 %s bytes）：' "$DIAG_BYTES"
    printf '%s' "$msg" | head -c "$DIAG_BYTES"; echo; }
  types="$(jq -Rrs --argjson n "$DIAG_EVENTS" 'split("\n") | map(fromjson? // empty)
    | map(.type // empty) | (if length > $n then ["…"] + .[-$n:] else . end)
    | join(" → ")' "$LOG" 2>/dev/null)"
  if [ -n "$types" ]; then
    printf 'opencode 事件序列：%s\n' "$(printf '%s' "$types" | head -c "$DIAG_BYTES")"
  else
    echo "opencode stdout 末 ${DIAG_BYTES} bytes（非 NDJSON 或全空）："; tail -c "$DIAG_BYTES" "$LOG"; echo
  fi
  echo "opencode stderr 末 ${DIAG_BYTES} bytes："; tail -c "$DIAG_BYTES" "$ERR"
}

# ── 執行 Opencode ──
# opencode 的 prompt 走命令列引數；
# prompt 前加 `--` 分隔符，防止以 `-` 開頭的 prompt 被誤解析為旗標（實測支援）
# stdin 一律接 /dev/null：2.x 會把非 TTY stdin 併入 message，參數優先的 prompt 會被夾帶 stdin 內容
# DECISION: 未採失敗自動開新重送，因 prompt 含副作用指示時會重複執行
if [ -n "$RESUME" ]; then
  opencode "${COMMON[@]}" --session "$RESUME" -- "$PROMPT" </dev/null >"$LOG" 2>"$ERR"
  if [ $? -ne 0 ]; then
    { echo "錯誤：resume 失敗（session 可能已失效）。確認無重複執行疑慮後，可不帶 -r 重送以開新對話。"
      diag; } >&2
    exit 3
  fi
else
  opencode "${COMMON[@]}" -- "$PROMPT" </dev/null >"$LOG" 2>"$ERR"
  # 開新失敗：CLI 非零即停，不信任部分輸出（可能是被中斷的殘缺回覆）
  if [ $? -ne 0 ]; then
    { echo "錯誤：opencode 執行失敗。"; diag; } >&2
    exit 1
  fi
fi

# ── 解析 NDJSON（slurp 整檔，多行文字安全）──
# 回覆：串接所有 text 事件的 part.text（多段輸出時依序合併）
ANSWER="$(jq -Rrs 'split("\n") | map(fromjson? // empty)
  | map(select(.type=="text") | .part.text // empty) | join("")' "$LOG")"
# session id：取第一個帶 sessionID 的事件
SID="$(jq -Rrs 'split("\n") | map(fromjson? // empty)
  | map(.sessionID // empty) | map(select(. != "")) | first // empty' "$LOG")"
# 輸出契約防護：id 必須是單行可見字元，否則末行標記會被撐成多行或被偽造
# DECISION: 未採嚴格字元集與先沿用後驗證，因理由同 ask-codex.sh
if [ -n "$SID" ] && ! [[ "$SID" =~ ^[[:graph:]]+$ ]]; then SID=""; fi
# resume 時若事件未帶合格 id，沿用傳入的 RESUME 以維持延續性
if [ -n "$RESUME" ] && [ -z "$SID" ] && [[ "$RESUME" =~ ^[[:graph:]]+$ ]]; then SID="$RESUME"; fi

# ── 輸出：回覆 + 供延續的 session id；失敗時一併印出診斷 ──
if [ -z "$ANSWER" ]; then
  { echo "錯誤：Opencode 無回覆。"; diag; } >&2
  exit 1
fi
printf '%s\n' "$ANSWER"
# 輸出契約：id 一定要有；缺失時警告呼叫端本段對話無法延續
if [ -n "$SID" ]; then
  printf '\n[External Advisor opencode session_id: %s]\n' "$SID"
else
  echo "[warn] 未取得 session_id，本段對話無法延續" >&2
fi
