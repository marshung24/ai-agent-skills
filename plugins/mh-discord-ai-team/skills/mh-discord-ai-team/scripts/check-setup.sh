#!/usr/bin/env bash
# Discord 串接建置檢查：唯讀偵測本機狀態，供 AI 在建置／排查開始時決定從哪一步接手
#
# 使用情境：見 setup.md〈流程總覽〉「檢查腳本」；FAIL 只擋所屬與相依步驟，其餘未受阻的步驟照做
# 輸出：stdout 每項一行 `<狀態> <步驟> <訊息>`，依步驟編號排序；步驟編號對應〈流程總覽〉
#   PASS 該項觀測成立／FAIL 收發不通、安全失守或資料外洩／WARN 非必要問題，不擋／INFO 現況說明／ASK 本機偵測不到，須問使用者
# 結束碼：有任一 FAIL 為 1，否則 0（不代表流程完成）；參數錯誤為 2
# 安全：不輸出 token、使用者或頻道 ID；唯一連外動作是以 token 查自身使用者與自身應用（只送往 discord.com）
# 依賴：jq、curl；不寫入任何檔案
#
# 用法：check-setup.sh [--offline | -h]
#   --offline   不連外，token 與 intent 不驗證
#   -h, --help  顯示本說明
set -u

usage() { awk 'NR == 1 { next } /^set -u/ { exit } { sub(/^# ?/, ""); print }' "$0"; }
OFFLINE=0
case "${1:-}" in
  "") ;;
  --offline) OFFLINE=1 ;;
  -h|--help) usage; exit 0 ;;
  *) echo "未知參數：$1" >&2; usage >&2; exit 2 ;;
esac

# 路徑皆為官方 discord plugin 的固定位置
HERE="$(cd "$(dirname "$0")" && pwd)"
CH_DIR="$HOME/.claude/channels/discord"
PLUGIN_KEY="discord@claude-plugins-official"
INSTALLED="$HOME/.claude/plugins/installed_plugins.json"
CACHE_DIR="$HOME/.claude/plugins/cache/claude-plugins-official/discord"
SEC_DIR="${MH_DC_SECRETARY_DIR:-$HOME/secretary}"
fail=0; out=""

# say <狀態> <步驟> <訊息>：暫存一行結果，結束時才依步驟排序
say() { out+="$(printf '%-4s %s %s' "$1" "$2" "$3")"$'\n'; [ "$1" = FAIL ] && fail=1; return 0; }
finish() { printf '%s' "$out" | sort -s -k2,2n; exit "$fail"; }
# env_val <鍵>：比照 server 取值（環境變數優先，其次 .env 第一筆）
env_val() { if [ -n "${!1+x}" ]; then printf '%s' "${!1}"; else sed -n "s/^$1=//p" "$CH_DIR/.env" 2>/dev/null | head -n 1; fi; }
# perm_of／mtime_of <檔>：GNU stat 失敗時改用 BSD（macOS）語法
perm_of() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
mtime_of() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"; }

# 步驟 5 前置工具：bun 跑 server，jq 與 curl 供檢查；缺 jq 無法解析設定，直接結束
for t in bun jq curl; do
  if command -v "$t" >/dev/null 2>&1; then say PASS 5.橋接層 "$t 在 PATH"; elif [ "$t" = bun ]; then say FAIL 5.橋接層 "bun 不在 PATH"; else say WARN 5.橋接層 "$t 不在 PATH"; fi
done
command -v jq >/dev/null 2>&1 || { say WARN 5.橋接層 "缺 jq，其餘未檢查"; finish; }

# 步驟 2、3、6 帳號、bot 與 token
# api <路徑>：輸出回應內容，末行為 HTTP 狀態碼；token 經 stdin 傳入，不出現在 argv
api() {
  printf 'url = "https://discord.com/api/v10/%s"\nheader = "Authorization: Bot %s"\nuser-agent = "DiscordBot (local-check, 1)"\n' "$1" "$token" \
    | curl -sS --max-time 10 -w '\n%{http_code}' -K - 2>/dev/null
}
token="$(env_val DISCORD_BOT_TOKEN)"
if [ -z "$token" ]; then
  say FAIL 6.token "$CH_DIR/.env 無 DISCORD_BOT_TOKEN"
  say ASK 2.帳號 "問使用者是否已有 Discord 帳號、可邀請 bot 的伺服器與 bot"
else
  if [ -f "$CH_DIR/.env" ]; then
    p="$(perm_of "$CH_DIR/.env")"
    if [ "$p" = 600 ]; then say PASS 6.token ".env 權限 600"; else say FAIL 6.token ".env 權限 ${p}，應為 600"; fi
  fi
  if [ "$OFFLINE" = 1 ]; then
    say INFO 6.token "--offline：未驗證 token 與 intent"
  else
    me="$(api users/@me)"; code="${me##*$'\n'}"
    if [ "$code" = 200 ]; then
      say PASS 2.帳號 "token 有效，帳號與 bot 已存在"
      app="$(api applications/@me)"
      # flags 的 bit 18／19 即 Message Content Intent（已核准／未驗證 bot 可用）
      if [ "${app##*$'\n'}" = 200 ] && flags="$(jq -er '.flags // 0' <<<"${app%$'\n'*}" 2>/dev/null)"; then
        if [ $(( (flags >> 18 | flags >> 19) & 1 )) = 1 ]; then say PASS 3.bot "Message Content Intent 已開"; else say FAIL 3.bot "Message Content Intent 未開，收到的訊息沒有內容"; fi
        if [ "$(jq -r '.bot_public' <<<"${app%$'\n'*}")" = true ]; then say INFO 3.bot "Public Bot 開啟（他人可邀請此 bot）"; else say PASS 3.bot "Public Bot 已關"; fi
      else
        say WARN 3.bot "查不到應用設定，intent 未檢查"
      fi
    elif [ "$code" = 401 ]; then
      say FAIL 6.token "token 無效或已重設"
    else
      say WARN 6.token "查詢失敗（HTTP ${code:-無回應}），token 未驗證"
    fi
  fi
fi

# 步驟 5 橋接層：plugin 已安裝、補丁在位、未全域啟用
paths="$(jq -r --arg k "$PLUGIN_KEY" '[.plugins[$k][]?.installPath // empty] | unique[]' "$INSTALLED" 2>/dev/null)"
if [ -n "$paths" ]; then
  say PASS 5.橋接層 "$PLUGIN_KEY 已安裝"
  "$HERE/patch-bridge.sh" --check >/dev/null 2>&1
  case $? in
    0) say PASS 5.橋接層 "橋接補丁在位" ;;
    1) say FAIL 5.橋接層 "橋接補丁不在位：跑 $HERE/patch-bridge.sh --apply 後重開接收 session" ;;
    *) say FAIL 5.橋接層 "橋接補丁與目前 plugin 版本不相容：更新本 skill；之前 Discord 停用" ;;
  esac
else
  say FAIL 5.橋接層 "$PLUGIN_KEY 未安裝"
fi
if [ -f "$HOME/.claude/settings.json" ] && ! jq -e . "$HOME/.claude/settings.json" >/dev/null 2>&1; then
  say WARN 5.橋接層 "全域 settings.json 無法解析，是否全域啟用未檢查"
elif [ "$(jq -r --arg k "$PLUGIN_KEY" '.enabledPlugins[$k] // false' "$HOME/.claude/settings.json" 2>/dev/null)" = true ]; then
  say FAIL 5.橋接層 "全域 settings.json 啟用了 discord plugin，每個 session 都會連線"
else
  say PASS 5.橋接層 "未全域啟用"
fi

# 步驟 7 存取設定：只輸出人數與數量，不輸出 ID
acc="$CH_DIR/access.json"
if [ ! -f "$acc" ]; then
  say FAIL 7.存取設定 "$acc 不存在（尚未寫入）"
elif ! jq -e 'type == "object"' "$acc" >/dev/null 2>&1; then
  say FAIL 7.存取設定 "access.json 無法解析，server 會改用 pairing 預設"
else
  pol="$(jq -r '.dmPolicy // "pairing"' "$acc")"; n="$(jq '.allowFrom // [] | length' "$acc")"
  if [ "$pol" = allowlist ]; then say PASS 7.存取設定 "dmPolicy=allowlist"; else say FAIL 7.存取設定 "dmPolicy=${pol}，應為 allowlist"; fi
  case "$n" in
    0) say FAIL 7.存取設定 "allowFrom 為空，沒有人能私訊或核准" ;;
    1) say PASS 7.存取設定 "allowFrom 1 人" ;;
    *) say WARN 7.存取設定 "allowFrom ${n} 人：名單內都能核准工具，須皆為負責人" ;;
  esac
  # 觸發字以樣式實際比對 "@all"，不比字面
  if jq -e '.mentionPatterns // [] | any(. as $p | try ("@all" | test($p; "i")) catch false)' "$acc" >/dev/null 2>&1; then
    say PASS 7.存取設定 "mentionPatterns 可觸發 @all"
  else
    say WARN 7.存取設定 "mentionPatterns 無 @all 觸發字"
  fi
  n="$(jq '[.groups // {} | .[] | select(.requireMention == false)] | length' "$acc")"
  if [ "$n" -gt 0 ]; then say WARN 7.存取設定 "$n 個頻道 requireMention=false，未 @ 的訊息也會觸發"; else say PASS 7.存取設定 "頻道皆需 @ 才觸發"; fi
  say INFO 11.頻道 "已授權頻道 $(jq '.groups // {} | length' "$acc") 個"
fi

# reg_missing <internal.md>：列出未填的 Discord 必要欄位；〈負責人〉依表頭名稱定位欄位
reg_missing() {
  awk -F'|' '
    function trim(s) { gsub(/^[ \t]+|[ \t]+$/, "", s); return s }
    /^## / { sec = $0; c_id = 0; c_un = 0; next }
    sec ~ /^## 祕書/ && NF >= 3 {
      k = trim($2); v = trim($3)
      if (k == "Discord bot username" && v ~ /^@?[A-Za-z0-9_.-]+$/) bn = 1
      if (k == "Discord bot user ID" && v ~ /^[0-9]+$/) bi = 1
    }
    sec ~ /^## 負責人/ && NF >= 3 {
      if (!c_id) { for (i = 2; i < NF; i++) { if (trim($i) == "Discord user ID") c_id = i; if (trim($i) == "Discord username") c_un = i } next }
      if (trim($c_id) ~ /^[0-9]+$/) { owner = 1; if (!c_un || trim($c_un) !~ /^@?[A-Za-z0-9_.]+$/) no_u = 1 }
    }
    END {
      o = ""
      if (!bn) o = o "Discord bot username、"
      if (!bi) o = o "Discord bot user ID、"
      if (!owner) o = o "負責人 Discord user ID、"; else if (no_u) o = o "負責人 Discord username、"
      sub(/、$/, "", o); print o
    }' "$1"
}

# 步驟 4、8 祕書目錄與登錄檔
if [ -d "$SEC_DIR" ]; then
  if ! command -v git >/dev/null 2>&1; then
    say WARN 4.祕書目錄 "祕書目錄存在；缺 git，是否在 repo 內未檢查"
  elif git -C "$SEC_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    say FAIL 4.祕書目錄 "祕書目錄 $SEC_DIR 在 git repo 內，資料含 ID 與個資，須改用非 repo 目錄"
  else
    say PASS 4.祕書目錄 "祕書目錄 $SEC_DIR"
  fi
  s="$SEC_DIR/.claude/settings.json"
  if jq -e --arg k "$PLUGIN_KEY" '.enabledPlugins[$k] == true' "$s" >/dev/null 2>&1; then say PASS 5.橋接層 "祕書目錄已啟用 discord plugin"; else say FAIL 5.橋接層 "祕書目錄 .claude/settings.json 未啟用 discord plugin"; fi
  if grep -q '^## Discord AI 團隊' "$SEC_DIR/AGENTS.md" 2>/dev/null; then say PASS 4.祕書目錄 "AGENTS.md 有〈Discord AI 團隊〉"; else say WARN 4.祕書目錄 "AGENTS.md 缺〈Discord AI 團隊〉段，Discord 一律只收件"; fi
  reg="$SEC_DIR/data/internal.md"
  if [ -f "$reg" ]; then
    miss="$(reg_missing "$reg")"
    if [ -n "$miss" ]; then say WARN 8.登錄檔 "internal.md 未填：${miss}"; else say PASS 8.登錄檔 "internal.md 的 Discord 必要欄位已填"; fi
    # 引言行（> 開頭）是模版說明，不計
    n="$(cat "$SEC_DIR"/data/internal.md "$SEC_DIR"/data/external.md "$SEC_DIR"/data/internal/*.md "$SEC_DIR"/data/external/*.md 2>/dev/null | grep -v '^>' | grep -c '<[^<>]\+>')"
    [ "$n" -gt 0 ] && say WARN 8.登錄檔 "登錄檔殘留 $n 行模版佔位 <…>"
  else
    say WARN 8.登錄檔 "缺 data/internal.md"
  fi
  bad="$(find "$SEC_DIR/data" -maxdepth 2 -type f -name '*.md' \( -path "$SEC_DIR/data/internal*" -o -path "$SEC_DIR/data/external*" \) ! -perm 600 2>/dev/null | wc -l | tr -d ' ')"
  if [ "$bad" -gt 0 ]; then say WARN 8.登錄檔 "$bad 個登錄檔權限非 600"; else say PASS 8.登錄檔 "登錄檔權限皆 600"; fi
else
  say FAIL 4.祕書目錄 "祕書目錄 $SEC_DIR 不存在（MH_DC_SECRETARY_DIR 可改）"
fi

# 步驟 4.3 啟動別名：shell 設定檔中的 claude-im 須為統一啟動器的定義（與 setup.md〈祕書目錄〉「啟動」同一行）；只檢查、不改寫
IM_ALIAS="$(cat <<'EOF'
alias claude-im='"$(jq -r '\''.plugins | to_entries[] | select(.key | test("^[^@]+-ai-team@")) | .value[0].installPath + "/skills/" + (.key | sub("@.*"; "")) + "/scripts/launch.sh"'\'' ~/.claude/plugins/installed_plugins.json | while read -r f; do [ -x "$f" ] && echo "$f" && break; done)"'
EOF
)"
# 各 shell 設定檔裡的每一份都要是新定義；哪一份生效依 shell 而定，不猜
cur_alias="$(cd "$HOME" && grep -h -E '^[[:space:]]*alias claude-im=' .bashrc .zshrc .bash_aliases .bash_profile .zprofile .profile 2>/dev/null | sed 's/^[[:space:]]*//')"
if [ -z "$cur_alias" ]; then say WARN 4.啟動別名 "shell 設定檔缺 claude-im，加入這一行：$IM_ALIAS"
elif ! grep -vxF -- "$IM_ALIAS" <<<"$cur_alias" | grep -q .; then say PASS 4.啟動別名 "claude-im 為統一啟動器"
else say WARN 4.啟動別名 "claude-im 不是統一啟動器的定義，改為這一行：$IM_ALIAS"; fi

# 步驟 10 接收 session：以執行檔名 claude 篩選再比對參數；npm 安裝者由 node 執行，看第二個字
procs="$(ps -A -ww -o pid= -o args= 2>/dev/null | awk '
  { c = $2; if (c ~ /(^|\/)node$/) c = $3; sub(/.*\//, "", c) }
  (c == "claude" || c == "cli.js") && / --channels / { print }')"
dc_hosts="$(grep -c 'plugin:discord@' <<<"$procs")"; im_hosts="$(grep -c 'plugin:' <<<"$procs")"
if [ "$dc_hosts" -gt 1 ]; then say FAIL 10.驗證 "$dc_hosts 個 session 接收 Discord，每則都會重複處理，只能留一個"
elif [ "$dc_hosts" = 1 ]; then
  say PASS 10.驗證 "接收 session 1 個"
elif [ "$im_hosts" -gt 0 ]; then say FAIL 10.驗證 "接收 session 未帶 plugin:discord，收不到 Discord：以 claude-im 重開"
else say INFO 10.驗證 "無接收 session 執行"; fi

# 執行中的 server 是否為目前版本且已載入補丁：比對工作目錄與啟動時間
srv_cwd() { readlink "/proc/$1/cwd" 2>/dev/null || lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'; }
# age_of <pid>：已執行秒數；etime 為 [[日-]時:]分:秒，macOS 無 etimes 故自行換算
age_of() { ps -o etime= -p "$1" 2>/dev/null | awk '{ d = 0; if (split($1, a, "-") == 2) { d = a[1]; $1 = a[2] } n = split($1, t, ":"); s = 0; for (i = 1; i <= n; i++) s = s * 60 + t[i]; print d * 86400 + s }'; }
# real_dir <目錄>：解析符號連結後的實際路徑，與 lsof／/proc 回報的工作目錄同基準（macOS /var → /private/var）
real_dir() { (cd "$1" 2>/dev/null && pwd -P) || printf '%s\n' "$1"; }
r_cache="$(real_dir "$CACHE_DIR")"
r_paths="$(while IFS= read -r x; do [ -n "$x" ] && real_dir "$x"; done <<<"$paths")"
stale=0; live=0
for p in $(pgrep -f 'bun.*server\.ts' 2>/dev/null); do
  d="$(srv_cwd "$p")"
  case "$d" in "$r_cache"/*) ;; *) continue ;; esac
  live=$((live + 1))
  if ! grep -qxF "$d" <<<"$r_paths"; then stale=$((stale + 1)); continue; fi
  age="$(age_of "$p")"
  [ -n "$age" ] && [ $(( $(date +%s) - age )) -lt "$(mtime_of "$d/server.ts")" ] && stale=$((stale + 1))
done
if [ "$stale" -gt 0 ]; then say FAIL 10.驗證 "$stale 個執行中的 Discord server 不是目前版本或早於補丁：結束 session，以 claude-im 重開"
elif [ "$live" -gt 0 ]; then say PASS 10.驗證 "執行中的 Discord server 為目前版本且晚於補丁"; fi
# token 應只在 .env；export 到 shell 會被所有子行程繼承
if env | grep -q '^DISCORD_'; then say FAIL 10.驗證 "目前 shell 有 DISCORD_ 環境變數"; else say PASS 10.驗證 "shell 無 DISCORD_ 環境變數"; fi

finish
