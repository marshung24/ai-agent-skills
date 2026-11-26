#!/usr/bin/env bash
# 祕書 session 啟動：一次帶起祕書目錄已啟用的 IM 平台；Discord 補丁不在位就補回，補不回則本次停用 Discord；
# Telegram 啟用時先結束孤兒 Telegram server
#
# 使用情境：以別名 claude-im 取代直接下 claude --channels；官方 plugin 更新後補丁會消失，所以每次啟動都先檢查
# 輸入：MH_DC_SECRETARY_DIR（預設 ~/secretary）下 .claude/settings.json 的 enabledPlugins
# 結束碼：2 祕書目錄不存在或設定檔無法解析／127 缺 claude 或 jq；其餘為 claude 的結束碼
#
# 用法：launch.sh [claude 參數…]
set -uo pipefail

SEC_DIR="${MH_DC_SECRETARY_DIR:-$HOME/secretary}"
TG="telegram@claude-plugins-official"
DC="discord@claude-plugins-official"
HERE="$(cd "$(dirname "$0")" && pwd)"

for t in claude jq; do command -v "$t" >/dev/null || { echo "缺 $t" >&2; exit 127; }; done
cd "$SEC_DIR" 2>/dev/null || { echo "祕書目錄不存在：$SEC_DIR" >&2; exit 2; }

# 已啟用的平台：沒有設定檔視為都沒啟用，壞掉的設定檔不猜
SET=.claude/settings.json
if [ -f "$SET" ] && ! jq -e 'type == "object"' "$SET" >/dev/null 2>&1; then
  echo "設定檔無法解析：$SEC_DIR/$SET" >&2; exit 2
fi
enabled() { [ -f "$SET" ] && [ "$(jq -r --arg k "$1" '.enabledPlugins[$k] // false' "$SET")" = true ]; }

# proc_cwd <PID> — 程序的工作目錄；Linux 讀 /proc，macOS 用 lsof；取不到時無輸出
proc_cwd() { readlink "/proc/$1/cwd" 2>/dev/null || lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'; }

# reap_tg_orphans — 結束孤兒 Telegram server：/mcp 重連後舊的 server 被 init 收養（PPID 1）仍在輪詢，會搶走新 session 的入站
# 只認 PPID 1、指令含 server.ts、工作目錄是 Telegram plugin 安裝目錄者；仍有父程序的（含其他 session）不動
reap_tg_orphans() {
  local dirs pid ppid cmd
  dirs="$(jq -r --arg k "$TG" '.plugins[$k][]?.installPath // empty' "$HOME/.claude/plugins/installed_plugins.json" 2>/dev/null)"
  [ -n "$dirs" ] || return 0
  ps -eo pid=,ppid=,args= 2>/dev/null | while read -r pid ppid cmd; do
    [ "$ppid" = 1 ] || continue
    case "$cmd" in *server.ts*) ;; *) continue ;; esac
    printf '%s\n' "$dirs" | grep -qxF -- "$(proc_cwd "$pid")" || continue
    if kill "$pid" 2>/dev/null; then echo "已結束孤兒 Telegram server（PID ${pid}）" >&2
    else echo "孤兒 Telegram server（PID ${pid}）無法結束，請手動 kill" >&2; fi
  done
}

# Telegram 必須排第一：其檢查腳本以「--channels plugin:telegram」認定接收 session
CHANNELS=(); EXTRA=()
# tg_stdin_patch — 有裝 mh-telegram-ai-team 時，由它的腳本補回「stdin EOF 即結束」（官方 plugin 更新會蓋掉）
tg_stdin_patch() {
  local d s
  d="$(jq -r '.plugins | to_entries[] | select(.key | startswith("mh-telegram-ai-team@")) | .value[0].installPath' \
       "$HOME/.claude/plugins/installed_plugins.json" 2>/dev/null | head -n 1)"
  s="$d/skills/mh-telegram-ai-team/scripts/patch-stdin-exit.sh"
  [ -n "$d" ] && [ -x "$s" ] || return 0
  "$s" --apply >/dev/null 2>&1 || echo "Telegram 的 stdin 補丁補不回，結束 session 後可能留下孤兒 server：跑 $s --check 看原因" >&2
}

if enabled "$TG"; then reap_tg_orphans; tg_stdin_patch; CHANNELS+=("plugin:$TG"); fi
if enabled "$DC"; then
  if "$HERE/patch-bridge.sh" --apply >/dev/null; then
    CHANNELS+=("plugin:$DC")
  else
    # DECISION: 未採只警告，因頻道成員可送出核准事件
    echo "本次停用 Discord（自帶的 --settings 本次不生效）：橋接補丁不在位且無法補回，跑 $HERE/check-setup.sh 看原因" >&2
    EXTRA=(--settings "{\"enabledPlugins\":{\"$DC\":false}}")
  fi
fi

# 使用者參數放在 --channels 之前，避免被當成平台清單；停用設定放在其後，重複的 --settings 以最後一個為準
if [ ${#CHANNELS[@]} -eq 0 ]; then
  echo "未啟用任何 IM 平台，以一般 session 啟動" >&2
  exec claude "$@" ${EXTRA[@]+"${EXTRA[@]}"}
fi
exec claude "$@" ${EXTRA[@]+"${EXTRA[@]}"} --channels "${CHANNELS[@]}"
