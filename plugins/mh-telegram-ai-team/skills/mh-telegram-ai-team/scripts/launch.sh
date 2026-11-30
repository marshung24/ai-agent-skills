#!/usr/bin/env bash
# IM 祕書 session 統一啟動器：一次帶起祕書目錄已啟用的 IM 平台；各平台的啟動前檢查交給該平台 skill 的 scripts/prestart.sh
#
# 使用情境：以別名 claude-im 取代直接下 claude --channels；每個 *-ai-team skill 各帶一份相同的本檔，版本較高的一份接手執行
# 輸入：MH_IM_SECRETARY_DIR（預設 ~/secretary；相容 MH_DC_SECRETARY_DIR）下 .claude/settings.json 的 enabledPlugins；
#       installed_plugins.json 中名稱符合 *-ai-team@* 的 plugin
# 結束碼：2 祕書目錄不存在或設定檔無法解析／3 已有接收 session 而未啟動／127 缺 claude 或 jq；其餘為 claude 的結束碼
#
# 用法：launch.sh [claude 參數…]
set -uo pipefail

LAUNCHER_VERSION=1
PRESTART_CONTRACT=1
SEC_DIR="${MH_IM_SECRETARY_DIR:-${MH_DC_SECRETARY_DIR:-$HOME/secretary}}"
INST="$HOME/.claude/plugins/installed_plugins.json"
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"

for t in claude jq; do command -v "$t" >/dev/null || { echo "缺 $t" >&2; exit 127; }; done

# skill_dirs — 已安裝的 *-ai-team skill，每行「skill 名稱<TAB>skill 目錄」；無安裝紀錄時無輸出
skill_dirs() {
  jq -r '.plugins // {} | to_entries[] | select(.key | test("^[^@]+-ai-team@")) | (.key | sub("@.*"; "")) as $n
         | "\($n)\t\(.value[0].installPath)/skills/\($n)"' "$INST" 2>/dev/null
}

# 選版：其他 skill 的啟動器版本較高就交給它，接手標記避免來回轉交
if [ -z "${MH_IM_LAUNCHER_HANDOFF:-}" ]; then
  best="$SELF"; bv=$LAUNCHER_VERSION
  while IFS=$'\t' read -r _ d; do
    f="$d/scripts/launch.sh"
    [ -f "$f" ] && [ "$f" != "$SELF" ] || continue
    v="$(sed -n 's/^LAUNCHER_VERSION=\([0-9][0-9]*\)$/\1/p' "$f" | head -n 1)"
    if [ -n "$v" ] && [ "$v" -gt "$bv" ]; then best="$f"; bv=$v; fi
  done < <(skill_dirs)
  [ "$best" = "$SELF" ] || MH_IM_LAUNCHER_HANDOFF=1 exec "$best" "$@"
fi

cd "$SEC_DIR" 2>/dev/null || { echo "祕書目錄不存在：$SEC_DIR" >&2; exit 2; }

# 已啟用的平台：沒有設定檔視為都沒啟用，壞掉的設定檔不猜
SET=.claude/settings.json
if [ -f "$SET" ] && ! jq -e 'type == "object"' "$SET" >/dev/null 2>&1; then
  echo "設定檔無法解析：$SEC_DIR/$SET" >&2; exit 2
fi
enabled() { [ -f "$SET" ] && [ "$(jq -r --arg k "$1" '.enabledPlugins[$k] // false' "$SET")" = true ]; }

# 各平台啟動前檢查：依 prestart 結束碼決定帶起、停用或列入重複清單
CHANNELS=(); OFF=(); RUNNING=""
while IFS=$'\t' read -r name d; do
  p="$d/scripts/prestart.sh"
  [ -x "$p" ] || continue
  desc="$("$p" --describe 2>/dev/null </dev/null)"
  key="$(sed -n 's/^plugin=//p' <<<"$desc" | head -n 1)"
  [ -n "$key" ] || { echo "$name 的 prestart.sh 未宣告平台，略過" >&2; continue; }
  enabled "$key" || continue
  # 契約版本不符只警告、照常執行，帶不帶得起仍依結束碼
  [ "$(sed -n 's/^contract=//p' <<<"$desc" | head -n 1)" = "$PRESTART_CONTRACT" ] \
    || echo "$name 的 prestart 契約版本與啟動器不符，照常嘗試；有異常請更新兩個 *-ai-team skill" >&2
  out="$("$p" "$SEC_DIR" </dev/null)"; rc=$?
  case $rc in
    0)  CHANNELS+=("plugin:$key") ;;
    20) CHANNELS+=("plugin:$key"); RUNNING="$RUNNING $out" ;;
    10) OFF+=("$key") ;;
    *)  echo "本次停用 ${key}：${name} 的 prestart 異常（結束碼 ${rc}）" >&2; OFF+=("$key") ;;
  esac
done < <(skill_dirs)

# 重複啟動：同使用者下執行中帶 --channels 且含本次任一平台的 claude；以執行檔名篩選，npm 安裝者由 node 執行看第二個字
if [ ${#CHANNELS[@]} -gt 0 ]; then
  RUNNING="$RUNNING $(ps -U "$(id -u)" -ww -o pid= -o args= 2>/dev/null | awk -v pat="${CHANNELS[*]}" '
    BEGIN { n = split(pat, ch, " ") }
    { c = $2; if (c ~ /(^|\/)node$/) c = $3; sub(/.*\//, "", c) }
    (c == "claude" || c == "cli.js") && / --channels / { for (i = 1; i <= n; i++) if (index($0, ch[i])) { print $1; break } }')"
fi
RUNNING="$(tr ' ' '\n' <<<"$RUNNING" | grep -E '^[0-9]+$' | sort -un | tr '\n' ' ' | sed 's/ $//')"
if [ -n "$RUNNING" ]; then
  info="$(for p in $RUNNING; do printf 'PID %s（啟動於 %s）' "$p" "$(ps -o lstart= -p "$p" 2>/dev/null | sed 's/^ *//')"; done)"
  if [ -t 0 ] && [ -t 2 ]; then
    printf '已有接收 session：%s，要結束它改用這個嗎？[y/N] ' "$info" >&2
    read -r ans || ans=""
    case "$ans" in y|Y|yes|YES) ;; *) echo "未啟動；既有 session 照常執行" >&2; exit 3 ;; esac
    # DECISION: 未採 kill -9，因強制結束會留下孤兒與未寫回的資料庫
    kill -TERM $RUNNING 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      left=""; for p in $RUNNING; do kill -0 "$p" 2>/dev/null && left="$left $p"; done
      [ -z "$left" ] && break; sleep 1
    done
    if [ -n "$left" ]; then echo "PID$left 10 秒內未結束，未啟動；請手動結束後再執行 claude-im" >&2; exit 3; fi
  else
    echo "已有接收 session：${info}，未啟動；要改用新的請先結束：kill $RUNNING" >&2; exit 3
  fi
fi

# 使用者參數放在 --channels 之前，避免被當成平台清單；停用設定放在其後，重複的 --settings 以最後一個為準
EXTRA=()
if [ ${#OFF[@]} -gt 0 ]; then
  EXTRA=(--settings "$(printf '%s\n' "${OFF[@]}" | jq -Rnc '{enabledPlugins: ([inputs | {(.): false}] | add)}')")
fi
if [ ${#CHANNELS[@]} -eq 0 ]; then
  echo "未啟用任何 IM 平台，以一般 session 啟動" >&2
  exec claude "$@" ${EXTRA[@]+"${EXTRA[@]}"}
fi
exec claude "$@" ${EXTRA[@]+"${EXTRA[@]}"} --channels "${CHANNELS[@]}"
