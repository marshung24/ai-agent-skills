#!/usr/bin/env bash
# Telegram 的啟動前檢查：由 IM 統一啟動器（launch.sh）在帶起 Telegram 前呼叫
#
# 使用情境：結束孤兒 Telegram server、補回 stdin 補丁（官方 plugin 更新會蓋掉），並找出仍佔用 Telegram 的既有 session
# 輸出：--describe 印 plugin=、contract=；檢查時訊息走 stderr、一行一件，偵測到既有 session 時 stdout 印其 PID
# 結束碼：0 可帶起（含已自動修復）／20 已有 session 佔用 Telegram；本檔不回 10，Telegram 不涉核准安全
#
# 用法：prestart.sh --describe | prestart.sh <祕書目錄>
set -uo pipefail

TG="telegram@claude-plugins-official"
[ "${1:-}" = --describe ] && { printf 'plugin=%s\ncontract=1\n' "$TG"; exit 0; }

HERE="$(cd "$(dirname "$0")" && pwd)"
LOCK="$HOME/.claude/channels/telegram/data/telegram.lock"

# proc_cwd <PID> — 程序的工作目錄；Linux 讀 /proc，macOS 用 lsof；取不到時無輸出
proc_cwd() { readlink "/proc/$1/cwd" 2>/dev/null || lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'; }

# 孤兒：/mcp 重連或結束 session 後舊的 server 被 init 收養（PPID 1）仍在輪詢，會搶走新 session 的入站
# 只認 PPID 1、指令含 server.ts、工作目錄是 Telegram plugin 安裝目錄者；仍有父程序的（含其他 session）不動
# 安裝目錄先解析符號連結，與 lsof／/proc 回報的工作目錄同基準（macOS /var → /private/var）
dirs="$(jq -r --arg k "$TG" '.plugins[$k][]?.installPath // empty' "$HOME/.claude/plugins/installed_plugins.json" 2>/dev/null \
  | while IFS= read -r d; do (cd "$d" 2>/dev/null && pwd -P) || printf '%s\n' "$d"; done)"
if [ -n "$dirs" ]; then
  ps -eo pid=,ppid=,args= 2>/dev/null | while read -r pid ppid cmd; do
    [ "$ppid" = 1 ] || continue
    case "$cmd" in *server.ts*) ;; *) continue ;; esac
    printf '%s\n' "$dirs" | grep -qxF -- "$(proc_cwd "$pid")" || continue
    if kill "$pid" 2>/dev/null; then echo "已結束孤兒 Telegram server（PID ${pid}）" >&2
    else echo "孤兒 Telegram server（PID ${pid}）無法結束，請手動 kill" >&2; fi
  done
fi

# stdin 補丁：讓 server 在 session 結束時自行退出，從源頭避免孤兒；補不回只警告
"$HERE/patch-stdin-exit.sh" --apply >/dev/null 2>&1 \
  || echo "Telegram 的 stdin 補丁補不回，結束 session 後可能留下孤兒 server：跑 $HERE/patch-stdin-exit.sh --check 看原因" >&2

# 既有佔用：鎖檔持有者仍在且有父程序（非孤兒）→ 往上找它所屬的 claude，回報給啟動器併入重複啟動的詢問
pid="$(cat "$LOCK" 2>/dev/null)"
case "$pid" in ''|*[!0-9]*) exit 0 ;; esac
kill -0 "$pid" 2>/dev/null || exit 0
case "$(ps -o args= -p "$pid" 2>/dev/null)" in *server.ts*) ;; *) exit 0 ;; esac
[ "$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')" = 1 ] && exit 0
p="$pid"; owner="$pid"
while [ -n "$p" ] && [ "$p" -gt 1 ]; do
  c="$(ps -o args= -p "$p" 2>/dev/null)"
  case "$c" in claude*|*/claude*|*cli.js*) owner="$p"; break ;; esac
  p="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')"
done
echo "Telegram 仍由 PID ${owner} 的 session 接收" >&2
echo "$owner"
exit 20
