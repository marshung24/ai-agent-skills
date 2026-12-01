#!/usr/bin/env bash
# 補丁腳本測試（TC15、TC18）：在隔離家目錄以官方 0.0.6 的副本執行，不碰真實安裝
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$("$HERE/plugin-dir.sh")/server.ts || exit 2
S=$HERE/../scripts/patch-bridge.ts
W="$(mktemp -d)"; trap 'chmod -R u+w "$W"; rm -rf "$W"' EXIT
pass=0; fail=0
ok() { if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL $1：期望 $2 得到 $3"; fi; }
sum() { sha256sum "$1" | cut -d' ' -f1; }
# st <GNU 格式> <BSD 格式> <檔…>：GNU stat 失敗時改用 BSD（macOS）語法
st() { local g=$1 b=$2; shift 2; stat -c "$g" "$@" 2>/dev/null || stat -f "$b" "$@"; }
[ "$(sum "$SRC" | cut -c1-12)" = 400387f4dd86 ] || { echo "官方版本不是 0.0.6，先回修設計"; exit 1; }

# ── TC15 CLI 契約 ──
H=$W/home; mkdir -p "$H/.claude/plugins" "$W/a" "$W/b"; cp "$SRC" "$W/a/"; cp "$SRC" "$W/b/"
cat > "$H/.claude/plugins/installed_plugins.json" <<J
{"plugins":{"discord@claude-plugins-official":[{"installPath":"$W/a"},{"installPath":"$W/b"},{"installPath":"$W/a"}]}}
J
run() { HOME=$H bun "$S" "$@" >"$W/out" 2>"$W/err"; echo $?; }
ok 15.check未補強 1 "$(run --check)"
ok 15.check逐檔三行 6 "$(grep -c 未補強 "$W/out")"
ok 15.apply 0 "$(run --apply)"
h1=$(sum "$W/a/server.ts"); b1=$(sum "$W/a/server.ts.bak-mh-discord"); m1=$(st %Y%s %m%z "$W/a/server.ts" "$W/a/server.ts.bak-mh-discord" | tr '\n' ' ')
ok 15.備份即原檔 "$(sum "$SRC")" "$b1"
ok 15.權限保留 "$(st %a %Lp "$SRC")" "$(st %a %Lp "$W/a/server.ts")"
sleep 1; ok 15.再apply 0 "$(run --apply)"
ok 15.冪等內容 "$h1" "$(sum "$W/a/server.ts")"
ok 15.冪等時間 "$m1" "$(st %Y%s %m%z "$W/a/server.ts" "$W/a/server.ts.bak-mh-discord" | tr '\n' ' ')"
ok 15.已補強行數 6 "$(grep -c 已補強 "$W/out")"
ok 15.check已補強 0 "$(run --check)"
sed 's/if (msg.author.bot) return/if (msg.author.bot) return;/' "$SRC" > "$W/b/server.ts"; hb=$(sum "$W/b/server.ts")
ok 15.一份不相容 3 "$(run --apply)"
ok 15.不相容不動 "$hb" "$(sum "$W/b/server.ts")"
ok 15.未知參數 2 "$(run --nope)"
ok 15.file缺路徑 2 "$(run --file)"
ok 15.檔案不存在 127 "$(run --check --file "$W/none.ts")"
echo '{"plugins":{}}' > "$H/.claude/plugins/installed_plugins.json"; ok 15.未安裝 127 "$(run --check)"
rm "$H/.claude/plugins/installed_plugins.json"; ok 15.無清單檔 127 "$(run --check)"
bun build --no-bundle "$W/a/server.ts" >"$W/js" 2>"$W/err"; ok 15.轉譯 0 $?

# ── TC18 狀態分支 ──
c() { mkdir -p "$W/c/$1"; echo "$W/c/$1/server.ts"; }
chk() { bun "$S" --check --file "$1" >/dev/null 2>&1; echo $?; }
app() { bun "$S" --apply --file "$1" >/dev/null 2>&1; echo $?; }
f=$(c clean); cp "$SRC" "$f"; ok 18.原始 1 "$(chk "$f")"
f=$(c patched); cp "$W/a/server.ts" "$f"; ok 18.已補強 0 "$(chk "$f")"; ok 18.已補強apply 0 "$(app "$f")"
bad() { local h; h=$(sum "$2"); ok "18.$1.check" 3 "$(chk "$2")"; ok "18.$1.apply" 3 "$(app "$2")"; ok "18.$1.不動" "$h" "$(sum "$2")"; }
f=$(c miss); grep -v 'patch v1 P2' "$W/a/server.ts" > "$f"; bad 缺一標記 "$f"
f=$(c dup); { cat "$SRC"; echo '  const chat_id = msg.channelId'; } > "$f"; bad 錨點重複 "$f"
f=$(c gone); sed 's/^  if (permMatch) {$/  if (permMatch !== null) {/' "$SRC" > "$f"; bad 錨點消失 "$f"
f=$(c old1); sed 's/patch v1 P/patch v0 P/' "$W/a/server.ts" > "$f"; bad 舊版無備份 "$f"
f=$(c old2); sed 's/patch v1 P/patch v0 P/' "$W/a/server.ts" > "$f"; cp "$SRC" "$f.bak-mh-discord"; ok 18.舊版有備份.check 3 "$(chk "$f")"; ok 18.舊版有備份.apply 0 "$(app "$f")"; ok 18.舊版有備份.結果 "$(sum "$W/a/server.ts")" "$(sum "$f")"
f=$(c old3); sed 's/patch v1 P/patch v0 P/' "$W/a/server.ts" > "$f"; cp "$W/c/gone/server.ts" "$f.bak-mh-discord"; bad 舊版備份不可用 "$f"
f=$(c order); awk '$0=="  const chat_id = msg.channelId"{next}{print}$0=="  if (permMatch) {"{print "  const chat_id = msg.channelId"}' "$SRC" > "$f"; bad 錨點順序不符 "$f"
f=$(c ro); cp "$SRC" "$f"; chmod 500 "$(dirname "$f")"; ok 18.唯讀目錄 3 "$(app "$f")"; ok 18.唯讀不動 "$(sum "$SRC")" "$(sum "$f")"; ok 18.無殘留 1 "$(ls -A "$(dirname "$f")" | wc -l | tr -d ' ')"
f=$(c crlf); sed 's/$/\r/' "$SRC" > "$f"; ok 18.CRLF.check 1 "$(chk "$f")"; ok 18.CRLF.apply 0 "$(app "$f")"; ok 18.CRLF.已補強 0 "$(chk "$f")"
ok 18.CRLF.保留換行 "$(wc -l < "$f" | tr -d ' ')" "$(grep -c $'\r$' "$f")"
echo "patch-bridge：通過 ${pass}，失敗 $fail"; [ $fail -eq 0 ]
