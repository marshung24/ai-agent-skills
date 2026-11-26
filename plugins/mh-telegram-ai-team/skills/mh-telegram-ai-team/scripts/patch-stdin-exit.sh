#!/usr/bin/env bash
# 補強強化版 telegram plugin 的 server.ts：MCP 連線關閉（stdin EOF）時自行結束
#
# 使用情境：強化版只處理 SIGINT／SIGTERM，Claude Code 結束 session 或 /mcp 重連時只結束直接子程序，
#           server.ts 會被 init 收養（PPID 1）繼續輪詢並佔住鎖，下一個 session 的 server 只能當 secondary、收不到訊息。
#           官方 plugin 更新或重跑強化版安裝會蓋掉本補丁，check-setup.sh 會提示重跑
# 輸出：一行狀態；--apply 另回報是否改寫
# 結束碼：--check 時已補強為 0、未補強為 1；--apply 成功（含原本已補強）為 0；找不到檔案或錨點不符為 3；參數錯誤為 2
# 依賴：awk、grep；改寫後須重開接 Telegram 的 session 才生效
#
# 用法：patch-stdin-exit.sh [--check | --apply] [--file <server.ts>]
#   --check      只判定是否已補強（預設）
#   --apply      補上 stdin EOF 結束處理，原檔備份為 server.ts.bak-stdin-exit
#   --file <路徑>  指定 server.ts；預設為 cache 內版本號最大的官方 telegram plugin 目錄
#   -h, --help   顯示本說明
set -uo pipefail

usage() { awk 'NR == 1 { next } /^set -u/ { exit } { sub(/^# ?/, ""); print }' "$0"; }

MARK='// mh-telegram-ai-team:patch stdin-exit v1'
ANCHOR='// Graceful shutdown — checkpoint and close the database.'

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

# 預設目標：與 check-setup.sh、tune-history.sh 同一判定，執行的是 cache 內版本號最大的目錄
if [ -z "$FILE" ]; then
  CACHE_DIR="$HOME/.claude/plugins/cache/claude-plugins-official/telegram"
  ver="$(ls "$CACHE_DIR" 2>/dev/null | sort -V | tail -n 1)"
  FILE="$CACHE_DIR/${ver:-?}/server.ts"
fi
[ -f "$FILE" ] || { echo "找不到 server.ts：$FILE" >&2; exit 3; }

# 已補強：標記恰好一處
marks="$(grep -cF -- "$MARK" "$FILE")"
if [ "$marks" -eq 1 ]; then echo "已補強：$FILE"; exit 0; fi
[ "$marks" -eq 0 ] || { echo "補丁標記重複（$marks 處），請人工檢查：$FILE" >&2; exit 3; }

# 錨點守門：關閉資料庫的 SIGINT／SIGTERM 區塊須恰好一處，否則上游已改寫，不盲改
[ "$(grep -cxF -- "$ANCHOR" "$FILE")" -eq 1 ] || { echo "錨點與預期不符，可能是上游改版；請人工檢查：$FILE" >&2; exit 3; }

if [ "$MODE" = check ]; then
  echo "未補強：$FILE"
  echo "改寫：$0 --apply，再重開接 Telegram 的 session"
  exit 1
fi

# 改寫：在錨點後的 SIGINT、SIGTERM 兩個處理區塊之後插入；process.exit 會觸發既有的 exit 處理並釋放鎖
cp -p "$FILE" "$FILE.bak-stdin-exit"
TMP="$(mktemp)"
awk -v anchor="$ANCHOR" -v mark="$MARK" '
  { print }
  $0 == anchor { armed = 1; next }
  armed && $0 == "});" && ++closed == 2 {
    print ""
    print mark " — Claude Code 關閉 MCP 連線時 stdin 收到 EOF；不結束會成為孤兒（PPID 1）繼續輪詢並佔住鎖"
    print "let mhStdinExiting = false;"
    print "const mhStdinExit = () => {"
    print "  if (mhStdinExiting) return;"
    print "  mhStdinExiting = true;"
    print "  try { messageStore.close(); } catch {}"
    print "  process.exit(0);"
    print "};"
    print "process.stdin.on(\"end\", mhStdinExit);"
    print "process.stdin.on(\"close\", mhStdinExit);"
    armed = 0; done = 1
  }
  END { if (!done) exit 4 }' "$FILE" > "$TMP" && cat "$TMP" > "$FILE"
rc=$?
rm -f "$TMP"

if [ "$rc" -eq 0 ] && [ "$(grep -cF -- "$MARK" "$FILE")" -eq 1 ]; then
  echo "已改寫（備份：$FILE.bak-stdin-exit）；重開接 Telegram 的 session 後生效"; exit 0
fi
echo "改寫失敗，已還原備份" >&2
cp -p "$FILE.bak-stdin-exit" "$FILE"
exit 3
