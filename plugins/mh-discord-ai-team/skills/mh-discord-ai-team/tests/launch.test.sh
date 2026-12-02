#!/usr/bin/env bash
# IM 統一啟動器測試（TC16）：假 claude 印出收到的參數，隔離家目錄，不啟動真的 session
# 前半以兩個 skill 的真實 prestart 驗整合行為，後半以假 prestart 驗啟動器契約（結束碼、契約版本、選版、重複啟動）
# 假 ps 一行一個程序：「PID PPID 命令列」，對應 im-lib.ts 的 listProcs
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$("$HERE/plugin-dir.sh")/server.ts || exit 2
REPO=$(cd "$HERE/../../../../.." && pwd)
S=$HERE/../scripts/launch.ts
W="$(cd "$(mktemp -d)" && pwd -P)"; trap 'rm -rf "$W"' EXIT; pass=0; fail=0
ok() { if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); printf 'FAIL %s\n  期望 %s\n  得到 %s\n' "$1" "$2" "$3"; fi; }
H=$W/home; SEC=$H/secretary; mkdir -p "$H/.claude/plugins" "$SEC/.claude" "$W/p" "$W/tg" "$W/bin"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "PWD=$PWD" "$@"\nexit 7\n' > "$W/bin/claude"; chmod +x "$W/bin/claude"
# 假 ps 預設無程序，避免讀到本機真的接收 session
noproc() { printf '#!/usr/bin/env bash\n' > "$W/bin/ps"; chmod +x "$W/bin/ps"; }; noproc
TGC=plugin:telegram@claude-plugins-official; DCC=plugin:discord@claude-plugins-official
OFF='--settings {"enabledPlugins":{"discord@claude-plugins-official":false}}'
# inst <JSON 片段…> — 寫安裝紀錄；預設兩個 skill 指向 repo、官方 plugin 指向暫存目錄
REAL="\"mh-telegram-ai-team@x\":[{\"installPath\":\"$REPO/plugins/mh-telegram-ai-team\"}],\"mh-discord-ai-team@x\":[{\"installPath\":\"$REPO/plugins/mh-discord-ai-team\"}]"
OFFI="\"discord@claude-plugins-official\":[{\"installPath\":\"$W/p\"}],\"telegram@claude-plugins-official\":[{\"installPath\":\"$W/tg\"}]"
inst() { local IFS=,; echo "{\"plugins\":{$*}}" > "$H/.claude/plugins/installed_plugins.json"; }
set_on() { echo "{\"enabledPlugins\":{\"telegram@claude-plugins-official\":$1,\"discord@claude-plugins-official\":$2},\"hooks\":{}}" > "$SEC/.claude/settings.json"; }
run() { PATH=$W/bin:$PATH HOME=$H bun "$S" "$@" >"$W/out" 2>"$W/err" </dev/null; rc=$?; args="$(tr '\n' ' ' <"$W/out")"; }
good() { cp "$SRC" "$W/p/server.ts"; }; bad() { sed 's/if (msg.author.bot) return/X/' "$SRC" > "$W/p/server.ts"; }

# ── 真實 prestart ──
inst "$REAL" "$OFFI"
good; set_on true true;  run --resume x; ok 兩者可補 "PWD=$SEC --resume x --channels $TGC $DCC " "$args"; ok 兩者.結束碼透傳 7 $rc
ok 兩者.確實補上 1 "$(grep -c 'patch v1 P2' "$W/p/server.ts")"
run "帶 空白 的提示"; ok 參數含空白 "帶 空白 的提示" "$(sed -n 2p "$W/out")"
h=$(sha256sum "$W/p/server.ts"); run; ok 已補強 "PWD=$SEC --channels $TGC $DCC " "$args"; ok 已補強不動 "$h" "$(sha256sum "$W/p/server.ts")"
bad; run --resume x; ok 兩者不相容 "PWD=$SEC --resume x $OFF --channels $TGC " "$args"; ok 不相容.有原因 1 "$(grep -c '本次停用 Discord' "$W/err")"
inst "$REAL"; run; ok 官方Discord未安裝 "PWD=$SEC $OFF --channels $TGC " "$args"
inst "$REAL" "$OFFI"; good; set_on false true; run; ok 只Discord "PWD=$SEC --channels $DCC " "$args"; ok 只Discord.不跑Telegram檢查 0 "$(grep -c 'Telegram' "$W/err")"
bad; run -c; ok 只Discord不相容 "PWD=$SEC -c $OFF " "$args"
bad; set_on true true; run --settings '{"model":"sonnet"}'; ok 停用設定併入使用者settings '{"model":"sonnet","enabledPlugins":{"discord@claude-plugins-official":false}}' "$(grep -A1 -x -- --settings "$W/out" | tail -1)"; ok 只有一份settings 1 "$(grep -cx -- --settings "$W/out")"
good; set_on true false; h=$(sha256sum "$W/p/server.ts"); run; ok 只Telegram "PWD=$SEC --channels $TGC " "$args"; ok 只Telegram不碰補丁 "$h" "$(sha256sum "$W/p/server.ts")"
ok Telegram.stdin補不回只警告 1 "$(grep -c 'stdin 補丁補不回' "$W/err")"
# 定時彙報：有設定檔就一律掛兩支 hook，三用途全關時不帶初始 prompt；啟用後不帶參數才帶
mkdir -p "$SEC/configs"; printf 'DIGEST_DAYS=1-7\nDIGEST_HOURS=00:00-24:00\nDIGEST_TZ=Asia/Taipei\n' > "$SEC/configs/digest.env"; set_on true false; run
ok 彙報全關仍掛hook "1:Stop PostToolUse" "$(sed -n 2p "$W/out" | grep -c -- --settings):$(sed -n 3p "$W/out" | grep -o '"Stop"\|"PostToolUse"' | tr -d '"' | tr '\n' ' ' | sed 's/ $//')"
printf 'DIGEST_ENABLED=1\nDIGEST_AT=09:00\n' >> "$SEC/configs/digest.env"; run; ok 彙報啟用帶prompt 1 "$(sed -n 2p "$W/out" | grep -c '^定時彙報已啟用')"
run -c; ok 彙報帶參數不帶prompt "-c" "$(sed -n 2p "$W/out")"
rm -r "$SEC/configs"; run; ok 無彙報設定不掛hook "PWD=$SEC --channels $TGC " "$args"
set_on false false; run x; ok 皆無 "PWD=$SEC x " "$args"; ok 皆無.提示 1 "$(grep -c '未啟用任何' "$W/err")"
rm "$SEC/.claude/settings.json"; run; ok 無設定檔 "PWD=$SEC " "$args"
echo '{壞' > "$SEC/.claude/settings.json"; run; ok 壞設定 "2:" "$rc:$args"
MH_IM_SECRETARY_DIR=$W/none run; ok 目錄不存在 "2:" "$rc:$args"
good; mkdir -p "$W/alt/.claude"; echo '{"enabledPlugins":{"discord@claude-plugins-official":true}}' > "$W/alt/.claude/settings.json"
MH_IM_SECRETARY_DIR=$W/alt run; ok 自訂目錄 "PWD=$W/alt --channels $DCC " "$args"
MH_DC_SECRETARY_DIR=$W/alt run; ok 自訂目錄.舊變數名 "PWD=$W/alt --channels $DCC " "$args"
MH_TG_SECRETARY_DIR=$W/alt run; ok 自訂目錄.TG舊變數名 "PWD=$W/alt --channels $DCC " "$args"
set_on true true; inst "\"mh-telegram-ai-team@x\":[{\"installPath\":\"$REPO/plugins/mh-telegram-ai-team\"}]" "$OFFI"; run
ok 只裝Telegram_skill "PWD=$SEC --channels $TGC " "$args"
set_on false true; inst "\"mh-discord-ai-team@x\":[{\"installPath\":\"$REPO/plugins/mh-discord-ai-team\"}]" "$OFFI"; good; run
ok 只裝Discord_skill "PWD=$SEC --channels $DCC " "$args"
set_on true true; inst "$OFFI" "\"mh-discord-ai-team@x\":[{\"installPath\":\"$REPO/plugins/mh-discord-ai-team\"}]" "\"mh-telegram-ai-team@x\":[{\"installPath\":\"$REPO/plugins/mh-telegram-ai-team\"}]"; run
ok 安裝順序相反 "PWD=$SEC --channels $DCC $TGC " "$args"

# 孤兒 Telegram server（Telegram prestart）：假 ps 回報三個常駐程序，只有 PPID 1 且工作目錄為 Telegram 安裝目錄者會被結束
inst "$REAL" "$OFFI"; good
mkdir -p "$W/other"; (cd "$W/tg" && exec sleep 300) & P1=$!; (cd "$W/tg" && exec sleep 300) & P2=$!; (cd "$W/other" && exec sleep 300) & P3=$!
trap 'kill $P1 $P2 $P3 2>/dev/null; rm -rf "$W"' EXIT
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "%s 1 bun server.ts" "%s 4242 bun server.ts" "%s 1 bun server.ts" "1 0 /sbin/init"\n' $P1 $P2 $P3 > "$W/bin/ps"; chmod +x "$W/bin/ps"
alive() { kill -0 "$1" 2>/dev/null && echo y || echo n; }
set_on false true; run; sleep 0.2; ok 孤兒.Telegram未啟用不動 "y y y" "$(alive $P1) $(alive $P2) $(alive $P3)"
set_on true true; run; sleep 0.2; ok 孤兒.只結束目標 "n y y" "$(alive $P1) $(alive $P2) $(alive $P3)"; ok 孤兒.印PID 1 "$(grep -c "PID $P1" "$W/err")"; ok 孤兒.照常啟動 "PWD=$SEC --channels $TGC $DCC " "$args"
noproc

# stdin 補丁補回成功（Telegram prestart）：cache 內放含錨點的 server.ts，啟動後應帶標記且無警告
TV=$H/.claude/plugins/cache/claude-plugins-official/telegram/0.0.7; mkdir -p "$TV"
printf '%s\n' '// Graceful shutdown — checkpoint and close the database.' 'process.on("SIGINT", () => {' '  messageStore.close();' '  process.exit(0);' '});' 'process.on("SIGTERM", () => {' '  messageStore.close();' '  process.exit(0);' '});' > "$TV/server.ts"
inst "$REAL" "$OFFI"; good; set_on true true; run
ok stdin補丁.補回 1 "$(grep -c 'mh-telegram-ai-team:patch stdin-exit v1' "$TV/server.ts")"; ok stdin補丁.成功無警告 0 "$(grep -c 'stdin 補丁' "$W/err")"; ok stdin補丁.照常啟動 "PWD=$SEC --channels $TGC $DCC " "$args"
rm -rf "$H/.claude/plugins/cache/claude-plugins-official/telegram"

# 鎖檔持有者（Telegram prestart 直接執行，用真的 ps）：持有者仍有父程序 → 回 20、stdout 印所屬 claude 的 PID
TP=$REPO/plugins/mh-telegram-ai-team/skills/mh-telegram-ai-team/scripts/prestart.ts; LK=$H/.claude/channels/telegram/data; mkdir -p "$LK" "$W/fake"
printf '#!/usr/bin/env bash\n(exec -a "bun server.ts" sleep 300) &\necho $! > "%s/srv.pid"\nwait\n' "$W" > "$W/fake/claude"; chmod +x "$W/fake/claude"
"$W/fake/claude" >/dev/null 2>&1 & FC=$!; for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$W/srv.pid" ] && break; sleep 0.1; done; SP=$(cat "$W/srv.pid")
SS=; trap 'kill $P1 $P2 $P3 $SP $FC $SS 2>/dev/null; rm -rf "$W"' EXIT
pre() { HOME=$H bun "$TP" "$SEC" >"$W/pout" 2>"$W/perr"; prc=$?; }
echo "$SP" > "$LK/telegram.lock"; pre; ok 鎖檔.持有者在 "20:$FC" "$prc:$(cat "$W/pout")"; ok 鎖檔.有說明 1 "$(grep -c "PID $FC 的 session" "$W/perr")"
echo "$FC" > "$LK/telegram.lock"; pre; ok 鎖檔.持有者不是server "0:" "$prc:$(cat "$W/pout")"
kill "$SP" "$FC" 2>/dev/null; sleep 0.2; echo "$SP" > "$LK/telegram.lock"; pre; ok 鎖檔.持有者已結束 "0:" "$prc:$(cat "$W/pout")"
echo abc > "$LK/telegram.lock"; pre; ok 鎖檔.內容非PID 0 $prc
rm -rf "$LK"

# ── 假 prestart：啟動器契約 ──
# stub <目錄> <plugin key> — 假 skill：--describe 依 STUB_CONTRACT，執行時印 STUB_OUT、回 STUB_RC
stub() {
  mkdir -p "$1/skills/$(basename "$1")/scripts"
  cat > "$1/skills/$(basename "$1")/scripts/prestart.ts" <<TS
const e = process.env
if (process.argv[2] === "--describe") { console.log("plugin=$2\\ncontract=" + (e.STUB_CONTRACT ?? "2")); process.exit(0) }
if (e.STUB_OUT) console.log(e.STUB_OUT)
process.exit(Number(e.STUB_RC ?? 0))
TS
}
stub "$W/a-ai-team" telegram@claude-plugins-official; stub "$W/b-ai-team" discord@claude-plugins-official
inst "\"a-ai-team@x\":[{\"installPath\":\"$W/a-ai-team\"}]" "\"b-ai-team@x\":[{\"installPath\":\"$W/b-ai-team\"}]"; set_on true true
run; ok 假.皆0 "PWD=$SEC --channels $TGC $DCC " "$args"
STUB_RC=10 run; ok 假.10皆停用 '--settings {"enabledPlugins":{"telegram@claude-plugins-official":false,"discord@claude-plugins-official":false}}' "$(sed -n '2,3p' "$W/out" | tr '\n' ' ' | sed 's/ $//')"
STUB_RC=10 run --settings '{"permissions":{"deny":["Edit(x)"]},"enabledPlugins":{"y@z":true}}'; ok 假.合併使用者settings '--settings {"permissions":{"deny":["Edit(x)"]},"enabledPlugins":{"y@z":true,"telegram@claude-plugins-official":false,"discord@claude-plugins-official":false}}' "$(sed -n '2,3p' "$W/out" | tr '\n' ' ' | sed 's/ $//')"
STUB_RC=10 run --settings '{bad'; ok 假.使用者settings無法解析不啟動 2 "$rc"
STUB_RC=99 run; ok 假.異常視同停用 2 "$(grep -c 'prestart 異常（結束碼 99）' "$W/err")"
STUB_CONTRACT=1 run; ok 假.契約不符只警告 2 "$(grep -c '契約版本與啟動器不符' "$W/err")"; ok 假.契約不符照常帶起 "PWD=$SEC --channels $TGC $DCC " "$args"
STUB_CONTRACT=1 STUB_RC=10 run; ok 假.契約不符帶不起才停用 0 "$(grep -c -- --channels "$W/out")"
STUB_RC=20 STUB_OUT=4321 run; ok 假.20拒絕 "3:" "$rc:$args"; ok 假.20印PID 1 "$(grep -c 'kill 4321' "$W/err")"
printf '#!/usr/bin/env bash\necho "555 1 /usr/bin/claude --channels %s"\n' "$DCC" > "$W/bin/ps"; chmod +x "$W/bin/ps"
run; ok 既有session拒絕 "3:" "$rc:$args"; ok 既有session.印PID 1 "$(grep -c 'kill 555' "$W/err")"
set_on true false; run; ok 既有session不同平台不擋 "PWD=$SEC --channels $TGC " "$args"
noproc; set_on true true
# 選版：另一份啟動器版本較高就由它接手；已接手者不再轉交
CS=$W/c-ai-team/skills/c-ai-team/scripts; mkdir -p "$CS"; cp "$HERE/../scripts/im-lib.ts" "$CS/"
sed 's/^const LAUNCHER_VERSION = 5;$/const LAUNCHER_VERSION = 9; console.error("HANDOFF");/' "$HERE/../scripts/launch.ts" > "$CS/launch.ts"
inst "\"a-ai-team@x\":[{\"installPath\":\"$W/a-ai-team\"}]" "\"c-ai-team@x\":[{\"installPath\":\"$W/c-ai-team\"}]"; set_on true false
run; ok 選版.較高者接手 "1:PWD=$SEC --channels $TGC " "$(grep -c HANDOFF "$W/err"):$args"
MH_IM_LAUNCHER_HANDOFF=1 run; ok 選版.已接手不轉交 0 "$(grep -c HANDOFF "$W/err")"
# 互動詢問（pty）：既有 session 為真的程序；n 或 Enter 不動它，y 送 SIGTERM 後啟動，10 秒內不退出就停手
if command -v python3 >/dev/null; then
  cat > "$W/drive_pty.py" <<'PY'
import os, pty, select, sys
ans = sys.argv[1].encode(); pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[2], sys.argv[2:])
out, sent = b"", False
while True:
    if not select.select([fd], [], [], 20)[0]: break
    try: data = os.read(fd, 4096)
    except OSError: break
    if not data: break
    out += data
    if not sent and b"[y/N]" in out: os.write(fd, ans + b"\n"); sent = True
sys.stdout.write(out.decode("utf-8", "replace")); sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
PY
  inst "\"a-ai-team@x\":[{\"installPath\":\"$W/a-ai-team\"}]" "\"b-ai-team@x\":[{\"installPath\":\"$W/b-ai-team\"}]"; set_on true true
  sess() { (exec -a claude-session sleep 300) >/dev/null 2>&1 & SS=$!; printf '#!/usr/bin/env bash\necho "%s 1 /usr/bin/claude --channels %s"\n' "$SS" "$DCC" > "$W/bin/ps"; }
  ask() { PATH=$W/bin:$PATH HOME=$H python3 -I "$W/drive_pty.py" "$1" bun "$S" > "$W/tout" 2>&1; trc=$?; }
  sess; ask n; ok 互動.n不結束 "3:y" "$trc:$(alive $SS)"; ok 互動.有詢問 1 "$(grep -c "PID $SS" "$W/tout")"
  ask ""; ok 互動.預設不結束 "3:y" "$trc:$(alive $SS)"; kill "$SS"
  sess; ask y; sleep 0.2; ok 互動.y結束後啟動 "7:n" "$trc:$(alive $SS)"; ok 互動.y帶起 "$TGC $DCC" "$(tr -d '\r' <"$W/tout" | grep -A2 -x -- --channels | tail -2 | tr '\n' ' ' | sed 's/ $//')"
  (trap '' TERM; exec -a claude-stubborn sleep 300) >/dev/null 2>&1 & SS=$!; printf '#!/usr/bin/env bash\necho "%s 1 /usr/bin/claude --channels %s"\n' "$SS" "$DCC" > "$W/bin/ps"
  ask y; ok 互動.不退出就停手 "3:y" "$trc:$(alive $SS)"; ok 互動.不退出有說明 1 "$(grep -c '10 秒內未結束' "$W/tout")"; kill -9 "$SS" 2>/dev/null
  noproc
else
  echo "略過互動詢問測試：缺 python3"
fi
mkdir "$W/nb"; for t in bash dirname env bun; do ln -s "$(command -v $t)" "$W/nb/$t"; done; PATH=$W/nb HOME=$H "$W/nb/bun" "$S" >/dev/null 2>&1; ok 缺claude 127 $?
# 兩份啟動器與共用函式須逐字相同（各 skill 獨立安裝，靠此維持單一內容）
for f in launch.ts im-lib.ts; do
  cmp -s "$REPO/plugins/mh-telegram-ai-team/skills/mh-telegram-ai-team/scripts/$f" "$HERE/../scripts/$f"; ok "一致.$f" 0 $?
done
echo "launch：通過 ${pass}，失敗 $fail"; [ $fail -eq 0 ]
