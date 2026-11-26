#!/usr/bin/env bash
# 啟動腳本測試（TC16）：假 claude 印出收到的參數，隔離家目錄，不啟動真的 session
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$("$HERE/plugin-dir.sh")/server.ts || exit 2
S=$HERE/../scripts/launch.sh
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT; pass=0; fail=0
ok() { if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); printf 'FAIL %s\n  期望 %s\n  得到 %s\n' "$1" "$2" "$3"; fi; }
H=$W/home; SEC=$H/secretary; mkdir -p "$H/.claude/plugins" "$SEC/.claude" "$W/p" "$W/bin"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "PWD=$PWD" "$@"\nexit 7\n' > "$W/bin/claude"; chmod +x "$W/bin/claude"
inst() { echo "{\"plugins\":{\"discord@claude-plugins-official\":[{\"installPath\":\"$W/p\"}]}}" > "$H/.claude/plugins/installed_plugins.json"; }
set_on() { echo "{\"enabledPlugins\":{\"telegram@claude-plugins-official\":$1,\"discord@claude-plugins-official\":$2},\"hooks\":{}}" > "$SEC/.claude/settings.json"; }
run() { PATH=$W/bin:$PATH HOME=$H "$S" "$@" >"$W/out" 2>"$W/err"; rc=$?; args="$(tr '\n' ' ' <"$W/out")"; }
TGC=plugin:telegram@claude-plugins-official; DCC=plugin:discord@claude-plugins-official
OFF='--settings {"enabledPlugins":{"discord@claude-plugins-official":false}}'
good() { cp "$SRC" "$W/p/server.ts"; inst; }; bad() { sed 's/if (msg.author.bot) return/X/' "$SRC" > "$W/p/server.ts"; inst; }
good; set_on true true;  run --resume x; ok 兩者可補 "PWD=$SEC --resume x --channels $TGC $DCC " "$args"; ok 兩者.結束碼透傳 7 $rc; ok 兩者.無警告 0 "$(wc -l <"$W/err" | tr -d ' ')"
ok 兩者.確實補上 1 "$(grep -c 'patch v1 P2' "$W/p/server.ts")"
run "帶 空白 的提示"; ok 參數含空白 "帶 空白 的提示" "$(sed -n 2p "$W/out")"
h=$(sha256sum "$W/p/server.ts"); run; ok 已補強 "PWD=$SEC --channels $TGC $DCC " "$args"; ok 已補強不動 "$h" "$(sha256sum "$W/p/server.ts")"
bad; run --resume x; ok 兩者不相容 "PWD=$SEC --resume x $OFF --channels $TGC " "$args"; ok 不相容.有原因 1 "$(grep -c '本次停用 Discord' "$W/err")"
rm "$H/.claude/plugins/installed_plugins.json"; run; ok 兩者未安裝 "PWD=$SEC $OFF --channels $TGC " "$args"
good; set_on false true; run; ok 只Discord "PWD=$SEC --channels $DCC " "$args"
bad; run -c; ok 只Discord不相容 "PWD=$SEC -c $OFF " "$args"
bad; set_on true true; run --settings '{"model":"sonnet"}'; ok 停用設定排最後 '{"enabledPlugins":{"discord@claude-plugins-official":false}}' "$(grep -A1 -x -- --settings "$W/out" | tail -1)"
good; set_on true false; h=$(sha256sum "$W/p/server.ts"); run; ok 只Telegram "PWD=$SEC --channels $TGC " "$args"; ok 只Telegram不碰補丁 "$h" "$(sha256sum "$W/p/server.ts")"
set_on false false; run x; ok 皆無 "PWD=$SEC x " "$args"; ok 皆無.提示 1 "$(grep -c '未啟用任何' "$W/err")"
rm "$SEC/.claude/settings.json"; run; ok 無設定檔 "PWD=$SEC " "$args"
echo '{壞' > "$SEC/.claude/settings.json"; run; ok 壞設定 "2:" "$rc:$args"
MH_DC_SECRETARY_DIR=$W/none run; ok 目錄不存在 "2:" "$rc:$args"
good; mkdir "$W/alt"; mkdir "$W/alt/.claude"; echo '{"enabledPlugins":{"discord@claude-plugins-official":true}}' > "$W/alt/.claude/settings.json"; MH_DC_SECRETARY_DIR=$W/alt run; ok 自訂目錄 "PWD=$W/alt --channels $DCC " "$args"
# 孤兒 Telegram server：假 ps 回報三個常駐程序，只有 PPID 1 且工作目錄為 Telegram 安裝目錄者會被結束
mkdir -p "$W/tg" "$W/other"; (cd "$W/tg" && exec sleep 300) & P1=$!; (cd "$W/tg" && exec sleep 300) & P2=$!; (cd "$W/other" && exec sleep 300) & P3=$!
trap 'kill $P1 $P2 $P3 2>/dev/null; rm -rf "$W"' EXIT
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "%s 1 bun server.ts" "%s 4242 bun server.ts" "%s 1 bun server.ts" "1 0 /sbin/init"\n' $P1 $P2 $P3 > "$W/bin/ps"; chmod +x "$W/bin/ps"
echo "{\"plugins\":{\"discord@claude-plugins-official\":[{\"installPath\":\"$W/p\"}],\"telegram@claude-plugins-official\":[{\"installPath\":\"$W/tg\"}]}}" > "$H/.claude/plugins/installed_plugins.json"
alive() { kill -0 "$1" 2>/dev/null && echo y || echo n; }
good; inst; echo "{\"plugins\":{\"discord@claude-plugins-official\":[{\"installPath\":\"$W/p\"}],\"telegram@claude-plugins-official\":[{\"installPath\":\"$W/tg\"}]}}" > "$H/.claude/plugins/installed_plugins.json"
set_on false true; run; sleep 0.2; ok 孤兒.Telegram未啟用不動 "y y y" "$(alive $P1) $(alive $P2) $(alive $P3)"
set_on true true; run; sleep 0.2; ok 孤兒.只結束目標 "n y y" "$(alive $P1) $(alive $P2) $(alive $P3)"; ok 孤兒.印PID 1 "$(grep -c "PID $P1" "$W/err")"; ok 孤兒.照常啟動 "PWD=$SEC --channels $TGC $DCC " "$args"
rm "$W/bin/ps"

# Telegram stdin 補丁：有裝 mh-telegram-ai-team 才代為 --apply，失敗只警告
TS=$W/tgskill/skills/mh-telegram-ai-team/scripts; mkdir -p "$TS"
printf '#!/usr/bin/env bash\necho "$@" >> "%s/stdin.log"\nexit ${STUB_RC:-0}\n' "$W" > "$TS/patch-stdin-exit.sh"; chmod +x "$TS/patch-stdin-exit.sh"
echo "{\"plugins\":{\"discord@claude-plugins-official\":[{\"installPath\":\"$W/p\"}],\"mh-telegram-ai-team@x\":[{\"installPath\":\"$W/tgskill\"}]}}" > "$H/.claude/plugins/installed_plugins.json"
set_on false true; rm -f "$W/stdin.log"; run; ok stdin補丁.Telegram未啟用不跑 n "$([ -f "$W/stdin.log" ] && echo y || echo n)"
set_on true true; run; ok stdin補丁.執行一次 "--apply" "$(cat "$W/stdin.log" 2>/dev/null)"; ok stdin補丁.成功無警告 0 "$(grep -c 'stdin 補丁' "$W/err")"
STUB_RC=3 run; ok stdin補丁.失敗只警告 1 "$(grep -c 'stdin 補丁補不回' "$W/err")"; ok stdin補丁.失敗照常啟動 "PWD=$SEC --channels $TGC $DCC " "$args"
rm "$TS/patch-stdin-exit.sh"; run; ok stdin補丁.腳本不在不報錯 "0:PWD=$SEC --channels $TGC $DCC " "$(grep -c 'stdin' "$W/err"):$args"
mkdir "$W/nb"; for t in bash dirname env; do ln -s "$(command -v $t)" "$W/nb/$t"; done; PATH=$W/nb HOME=$H "$S" >/dev/null 2>&1; ok 缺claude 127 $?
echo "launch：通過 ${pass}，失敗 $fail"; [ $fail -eq 0 ]
