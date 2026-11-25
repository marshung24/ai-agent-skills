#!/usr/bin/env bash
# 官方 discord plugin 補丁：改寫本機副本的 server.ts，補上其他 bot 放行、核准身分與限速
#
# 使用情境：安裝時與每次啟動前執行；官方 plugin 換版本會換成未補強的新目錄，重跑即可補回
# 補丁：P1 放行其他 bot 的訊息（須明確 @ 或命中觸發字）／P2 文字核准只認 allowFrom／P3 非 allowFrom 者限速
# 輸出：每補丁一行 `<檔案> <P1|P2|P3> <已補強|未補強|不相容>`；--apply 另回報是否改寫
# 結束碼：0 全部已補強／1 --check 時可補強但未補強／3 不相容或改寫失敗（原檔不動）／2 參數錯誤／127 缺依賴、未安裝或找不到檔案
# 依賴：jq、awk；改寫後須重開接 Discord 的 session 才生效
#
# 用法：patch-bridge.sh [--check | --apply] [--file <server.ts>]
#   --check      只判定狀態（預設）
#   --apply      補強；原檔備份為同目錄 server.ts.bak-mh-discord
#   --file <路徑>  指定 server.ts；預設為 installed_plugins.json 記錄的每一個安裝路徑
#   -h, --help   顯示本說明
set -uo pipefail

usage() { awk 'NR == 1 { next } /^set -u/ { exit } { sub(/^# ?/, ""); print }' "$0"; }

PLUGIN_KEY="discord@claude-plugins-official"
INSTALLED="$HOME/.claude/plugins/installed_plugins.json"
MARK="mh-discord-ai-team:patch"
VER="v1"
BACKUP_SUFFIX=".bak-mh-discord"

# 錨點：官方原文整行比對，上游改寫任一行即判不相容、不盲改
A_EVENT="client.on('messageCreate', msg => {"
A_P1="  if (msg.author.bot) return"
A_FUNC="async function handleInbound(msg: Message): Promise<void> {"
A_P3="  const chat_id = msg.channelId"
A_P2="  if (permMatch) {"

MODE=check; FILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) MODE=check; shift ;;
    --apply) MODE=apply; shift ;;
    --file) [ -n "${2:-}" ] || { echo "--file 須帶路徑" >&2; exit 2; }; FILE="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知參數：$1" >&2; usage >&2; exit 2 ;;
  esac
done

command -v awk >/dev/null || { echo "缺 awk" >&2; exit 127; }

# 目標清單：同一份 plugin 可能有多個安裝範圍，路徑去重後逐一處理
TARGETS=()
if [ -n "$FILE" ]; then
  TARGETS=("$FILE")
else
  command -v jq >/dev/null || { echo "缺 jq" >&2; exit 127; }
  while IFS= read -r p; do
    [ -n "$p" ] && TARGETS+=("$p/server.ts")
  done < <(jq -r --arg k "$PLUGIN_KEY" '[.plugins[$k][]?.installPath // empty] | unique[]' "$INSTALLED" 2>/dev/null)
  [ ${#TARGETS[@]} -gt 0 ] || { echo "$PLUGIN_KEY 未安裝" >&2; exit 127; }
fi

# lines <整行內容> <檔>：完全相同的行數
lines() { awk -v want="$1" '$0 == want { n++ } END { print n + 0 }' "$2"; }
# hits <字串> <檔>：出現該字串的行數
hits() { awk -v want="$1" 'index($0, want) { n++ } END { print n + 0 }' "$2"; }
# lineno <整行內容> <檔>：第一個相同行的行號，沒有為 0
lineno() { awk -v want="$1" '$0 == want { print NR; found = 1; exit } END { if (!found) print 0 }' "$2"; }

# anchors_ok <檔>：錨點各恰一處且前後順序符合（P3 在 gate 之後、文字核准之前）
anchors_ok() {
  local a
  for a in "$A_EVENT" "$A_P1" "$A_FUNC" "$A_P3" "$A_P2"; do [ "$(lines "$a" "$1")" = 1 ] || return 1; done
  local e b f c d
  e="$(lineno "$A_EVENT" "$1")"; b="$(lineno "$A_P1" "$1")"; f="$(lineno "$A_FUNC" "$1")"
  c="$(lineno "$A_P3" "$1")"; d="$(lineno "$A_P2" "$1")"
  [ "$b" -eq $((e + 1)) ] && [ "$b" -lt "$f" ] && [ "$f" -lt "$c" ] && [ "$c" -lt "$d" ]
}

# state_of <檔>：印 patched（已補強）／clean（未補強、可套用）／old（舊版標記）／bad（不相容）
state_of() {
  local total cur n
  total="$(hits "$MARK v" "$1")"; cur="$(hits "$MARK $VER P" "$1")"
  if [ "$total" = 0 ]; then if anchors_ok "$1"; then echo clean; else echo bad; fi; return; fi
  if [ "$cur" = 0 ]; then echo old; return; fi
  for n in 1 2 3; do [ "$(hits "$MARK $VER P$n" "$1")" = 1 ] || { echo bad; return; }; done
  if [ "$total" = 3 ]; then echo patched; else echo bad; fi
}

# report <檔> <狀態>：逐補丁輸出；整檔不是已補強或未補強時，三項一律列不相容
report() {
  local word n
  case "$2" in patched) word=已補強 ;; clean) word=未補強 ;; *) word=不相容 ;; esac
  for n in 1 2 3; do echo "$1 P$n $word"; done
}

# helpers：插在 messageCreate 之前的純函式；標記之間可單獨抽出測試，時間與身分由參數傳入
helpers() {
  cat <<'TS'
// mh-discord-ai-team:pure begin
// 其他 bot 的訊息只在本文明確 @ 自己或命中觸發字時放行；自己、webhook、bot 私訊一律不收
function mhAcceptAuthor(m: { authorId: string; isBot: boolean; isWebhook: boolean; isDM: boolean; content: string;
  mentionsSelf: boolean; selfId: string | undefined; patterns: string[] }): boolean {
  if (m.isWebhook || (m.selfId !== undefined && m.authorId === m.selfId)) return false
  if (!m.isBot) return true
  if (m.selfId === undefined || m.isDM) return false
  if (m.mentionsSelf && (m.content.includes(`<@${m.selfId}>`) || m.content.includes(`<@!${m.selfId}>`))) return true
  for (const p of m.patterns) {
    try { if (new RegExp(p, 'i').test(m.content)) return true } catch {}
  }
  return false
}
// 滑動窗限速：每發話者 60 秒 5 則、3600 秒 60 則，跨頻道合計；被擋的不計入
function mhOverLimit(hits: Map<string, number[]>, senderId: string, exempt: boolean, now: number): boolean {
  if (exempt) return false
  const kept = (hits.get(senderId) ?? []).filter(t => now - t < 3_600_000)
  const over = kept.length >= 60 || kept.filter(t => now - t < 60_000).length >= 5
  if (!over) kept.push(now)
  hits.set(senderId, kept)
  return over
}
// 文字核准只認核准名單
function mhCanApprove(allowFrom: string[], senderId: string): boolean {
  return allowFrom.includes(senderId)
}
// mh-discord-ai-team:pure end
const mhHits = new Map<string, number[]>()

TS
}

# render <來源檔>：stdout 輸出補強後內容；逐行比對錨點，其餘原樣
render() {
  local hf; hf="$(mktemp)" || return 1
  helpers > "$hf"
  awk -v hf="$hf" -v m="$MARK $VER" -v ev="$A_EVENT" -v p1="$A_P1" -v p2="$A_P2" -v p3="$A_P3" '
    $0 == ev { while ((getline l < hf) > 0) print l; print; next }
    $0 == p1 {
      print "  // " m " P1"
      print "  if (!mhAcceptAuthor({"
      print "    authorId: msg.author.id, isBot: msg.author.bot, isWebhook: !!msg.webhookId,"
      print "    isDM: msg.channel.type === ChannelType.DM, content: msg.content,"
      print "    mentionsSelf: !!client.user && msg.mentions.users.has(client.user.id),"
      print "    selfId: client.user?.id, patterns: msg.author.bot ? (loadAccess().mentionPatterns ?? []) : [],"
      print "  })) return"
      next
    }
    $0 == p3 {
      print "  // " m " P3"
      print "  if (mhOverLimit(mhHits, msg.author.id, result.access.allowFrom.includes(msg.author.id), Date.now())) {"
      print "    process.stderr.write(`discord channel: rate limited sender ${msg.author.id}\\n`)"
      print "    return"
      print "  }"
      print; next
    }
    $0 == p2 {
      print "  // " m " P2"
      print "  if (permMatch && mhCanApprove(result.access.allowFrom, msg.author.id)) {"
      next
    }
    { print }' "$1"
  local rc=$?
  rm -f "$hf"
  return $rc
}

# apply_to <目標檔> <來源檔>：由未補強的來源產生暫存檔，確認已補強才原子替換；失敗時目標不動
apply_to() {
  local dst="$1" src="$2" tmp
  tmp="$(mktemp "$(dirname "$dst")/.server.ts.mh.XXXXXX" 2>/dev/null)" || { echo "無法寫入：$(dirname "$dst")" >&2; return 1; }
  if cp -p "$dst" "$tmp" && render "$src" > "$tmp" && [ "$(state_of "$tmp")" = patched ]; then
    if [ "$src" = "$dst" ]; then cp -p "$dst" "$dst$BACKUP_SUFFIX" || { rm -f "$tmp"; return 1; }; fi
    mv -f "$tmp" "$dst" && return 0
  fi
  rm -f "$tmp"
  return 1
}

# 逐檔處理，取最差結果
worst=0
raise() { [ "$1" -gt "$worst" ] && worst="$1"; return 0; }
for f in "${TARGETS[@]}"; do
  [ -f "$f" ] || { echo "找不到 server.ts：$f" >&2; raise 127; continue; }
  st="$(state_of "$f")"
  if [ "$MODE" = check ]; then
    report "$f" "$st"
    case "$st" in patched) ;; clean) raise 1 ;; *) raise 3 ;; esac
    continue
  fi
  # 補強：已補強不動；舊版標記須有未補強的備份才重做
  case "$st" in
    patched) report "$f" "$st"; echo "已是補強狀態，未改寫"; continue ;;
    clean) src="$f" ;;
    old) src="$f$BACKUP_SUFFIX"; { [ -f "$src" ] && [ "$(state_of "$src")" = clean ]; } || src="" ;;
    *) src="" ;;
  esac
  if [ -z "$src" ]; then
    report "$f" "$st"; echo "與本補丁不相容，未改寫；可能是上游改版，請更新本 skill：$f" >&2; raise 3; continue
  fi
  if apply_to "$f" "$src"; then
    report "$f" patched; echo "已改寫（備份：$f${BACKUP_SUFFIX}）；重開接 Discord 的 session 後生效"
  else
    report "$f" "$st"; echo "改寫失敗，原檔不動：$f" >&2; raise 3
  fi
done
exit "$worst"
