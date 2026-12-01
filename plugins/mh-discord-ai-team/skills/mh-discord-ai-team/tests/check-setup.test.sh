#!/usr/bin/env bash
# 檢查腳本測試（TC17）：隔離家目錄，假 Discord API 伺服器與假 ps 控制外部回應，逐一注入 FAIL／WARN 條件
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$("$HERE/plugin-dir.sh")/server.ts || exit 2
S=$HERE/../scripts/check-setup.ts
P=${S%/*}/patch-bridge.ts
W="$(mktemp -d)"; BG=(); trap 'for p in ${BG[@]+"${BG[@]}"} ${APIPID:-}; do kill "$p" 2>/dev/null; done; rm -rf "$W"' EXIT; pass=0; fail=0
TOK=FAKETOKEN.abc.def; UID1=184695080709324800; CHAN=846209781206941736
ok() { if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); printf 'FAIL %s：期望 %s 得到 %s\n' "$1" "$2" "$3"; fi; }
mkdir -p "$W/bin"; REALPS="$(command -v ps)"
# 假 API：回應取自 $W/me、$W/app（內容＋末行狀態碼），每個請求記一行「路徑 Authorization 標頭」到 $W/api.log
cat > "$W/api.ts" <<'TS'
const W = process.argv[2]
const fs = require("fs")
const srv = Bun.serve({ port: 0, fetch(req) {
  const u = new URL(req.url); fs.appendFileSync(`${W}/api.log`, `${u.pathname} ${req.headers.get("authorization")}\n`)
  const raw = fs.readFileSync(`${W}/${u.pathname.endsWith("applications/@me") ? "app" : "me"}`, "utf8")
  const i = raw.lastIndexOf("\n"), code = Number(raw.slice(i + 1))
  if (code === 0) return new Promise(() => {})
  return new Response(raw.slice(0, i), { status: code })
} })
fs.writeFileSync(`${W}/port`, String(srv.port))
TS
: > "$W/api.log"; bun "$W/api.ts" "$W" & APIPID=$!; for _ in $(seq 50); do [ -s "$W/port" ] && break; sleep 0.1; done
API=http://127.0.0.1:$(cat "$W/port")
# 假 ps：程序清單（-A）取自 $W/ps 加上真的 server.ts 程序（以同名 sleep 代替），其餘查詢交給真的 ps
cat > "$W/bin/ps" <<C
#!/usr/bin/env bash
case "\$*" in *-A*) cat "$W/ps"; "$REALPS" "\$@" | grep 'server\.ts'; true ;; *) exec "$REALPS" "\$@" ;; esac
C
chmod +x "$W/bin/ps"
TGC=plugin:telegram@claude-plugins-official; DCC=plugin:discord@claude-plugins-official
base() { # 全部正確的起點
  H=$W/home; rm -rf "$H"; V=$H/.claude/plugins/cache/claude-plugins-official/discord/0.0.6; SEC=$H/secretary; CH=$H/.claude/channels/discord
  mkdir -p "$V" "$SEC/.claude" "$SEC/data" "$CH"; cp "$SRC" "$V/server.ts"; bun "$P" --apply --file "$V/server.ts" >/dev/null
  echo "{\"plugins\":{\"discord@claude-plugins-official\":[{\"installPath\":\"$V\"}]}}" > "$H/.claude/plugins/installed_plugins.json"
  echo '{"enabledPlugins":{}}' > "$H/.claude/settings.json"
  echo '{"enabledPlugins":{"telegram@claude-plugins-official":true,"discord@claude-plugins-official":true}}' > "$SEC/.claude/settings.json"
  echo "DISCORD_BOT_TOKEN=$TOK" > "$CH/.env"; chmod 600 "$CH/.env"
  echo "{\"dmPolicy\":\"allowlist\",\"allowFrom\":[\"$UID1\"],\"groups\":{\"$CHAN\":{\"requireMention\":true,\"allowFrom\":[]}},\"mentionPatterns\":[\"\\\\B@all\\\\b\"]}" > "$CH/access.json"
  printf '## Discord AI 團隊\n- 資料目錄 `data/`\n' > "$SEC/AGENTS.md"
  printf '%s\n' '# 己方' '' '> <說明>' '' '## 祕書' '' '| 欄位 | 值 |' '|---|---|' '| bot username | @a_bot |' '| Discord bot username | alice-max |' '| Discord bot user ID | 1190000000000000000 |' '' '## 負責人' '' '| user ID | username | 暱稱 | Discord user ID | Discord username | Discord 私訊頻道 ID |' '|---|---|---|---|---|---|' "| 412222222 | @alice | A | $UID1 | alice.w | |" > "$SEC/data/internal.md"
  printf '# 外部\n' > "$SEC/data/external.md"; chmod 600 "$SEC"/data/*.md
  printf '{"id":"1190","username":"a.dc"}\n200' > "$W/me"; printf '{"flags":524288,"bot_public":false}\n200' > "$W/app"
  echo "123 1 /usr/bin/claude --channels $TGC $DCC" > "$W/ps"; : > "$W/api.log"
  printf '%s\n' "$(bun -e 'import { IM_FN_SH } from "'"${S%/*}"'/im-lib.ts"; console.log(IM_FN_SH)')" > "$H/.bashrc"
}
run() { env -u DISCORD_BOT_TOKEN MH_DC_API_BASE="$API" PATH="$W/bin:$PATH" HOME="$H" bun "$S" "$@" >"$W/out" 2>"$W/err"; rc=$?; cat "$W/out" >> "$W/all"; }
has() { grep -qE "^$1 +$2" "$W/out" && echo y || echo n; }
hit() { run; ok "$1.$2" y "$(has "$2" "$3")"; ok "$1.結束碼" "$([ "$2" = FAIL ] && echo 1 || echo 0)" "$rc"; }
J() { jq "$2" "$1" > "$W/j" && cat "$W/j" > "$1"; }
# sedf <sed 指令> <檔>：就地改寫，避開 GNU／BSD sed -i 語法差異
sedf() { sed "$1" "$2" > "$W/e" && cat "$W/e" > "$2"; }
# mt <秒差> <檔>：把修改時間設為現在加秒差，避開 GNU／BSD touch -d 語法差異
mt() { bun -e 'const t = Date.now() / 1000 + Number(process.argv[1]); require("fs").utimesSync(process.argv[2], t, t)' -- "$1" "$2"; }

# 唯讀判定不計 bun 自身的轉譯快取（~/.bun；macOS 在 ~/Library/Caches）
base; tree() { (cd "$H" && find . \( -path ./.bun -o -path ./Library \) -prune -o -type f -exec sha256sum {} + | sort | sha256sum); }; t0="$(tree)"; run
ok 全對.無FAIL 0 "$(grep -c '^FAIL' "$W/out")"; ok 全對.無WARN 0 "$(grep -c '^WARN' "$W/out")"; ok 全對.結束碼 0 $rc; ok 全對.唯讀 "$t0" "$(tree)"; ok 全對.stderr空 0 "$(wc -c <"$W/err" | tr -d ' ')"
ok 全對.排序 "$(awk '{print $2+0}' "$W/out")" "$(awk '{print $2+0}' "$W/out" | sort -n)"
ok token只在標頭 "/users/@me Bot $TOK" "$(head -n 1 "$W/api.log")"
base; run --offline; ok offline不連外 0 "$(wc -l <"$W/api.log" | tr -d ' ')"; ok offline.結束碼 0 $rc
run --nope; ok 參數錯誤 2 $rc

base; rm "$CH/.env"; hit 無token FAIL 6; ok 無token.ASK y "$(has ASK 2)"
base; chmod 644 "$CH/.env"; hit env權限 FAIL 6
base; printf '{}\n401' > "$W/me"; hit 401 FAIL 6
base; printf '\n503' > "$W/me"; hit 查詢失敗 WARN 6
base; printf '{}\n500' > "$W/app"; hit 應用查不到 WARN 3
base; printf '{"flags":0,"bot_public":false}\n200' > "$W/app"; hit intent關 FAIL 3
base; printf '{"flags":262144,"bot_public":false}\n200' > "$W/app"; run; ok intent核准版 y "$(has PASS 3)"
base; printf '{"flags":524288,"bot_public":true}\n200' > "$W/app"; hit public開 INFO 3
base; echo '{"plugins":{}}' > "$H/.claude/plugins/installed_plugins.json"; hit 未安裝 FAIL 5
base; cp "$SRC" "$V/server.ts"; hit 未補強 FAIL 5; ok 未補強訊息 y "$(grep -q '不在位' "$W/out" && echo y)"
base; echo x > "$V/server.ts"; hit 不相容 FAIL 5; ok 不相容訊息 y "$(grep -q '不相容' "$W/out" && echo y)"
base; rm "$V/server.ts"; hit 檔案不在 FAIL 5; ok 檔案不在訊息 y "$(grep -q '找不到 plugin 檔案' "$W/out" && echo y)"
# bun 以絕對路徑執行、PATH 找不到 bun 時須報 FAIL
base; mkdir -p "$W/nobun"; env -u DISCORD_BOT_TOKEN HOME="$H" PATH="$W/nobun" "$(command -v bun)" "$S" --offline >"$W/out" 2>/dev/null; ok 無bun.FAIL y "$(grep -q '^FAIL 5.橋接層 bun 不在 PATH' "$W/out" && echo y)"
base; echo '{"enabledPlugins":{"discord@claude-plugins-official":true}}' > "$H/.claude/settings.json"; hit 全域啟用 FAIL 5
base; echo '{壞' > "$H/.claude/settings.json"; hit 全域壞檔 WARN 5
base; J "$SEC/.claude/settings.json" '.enabledPlugins["discord@claude-plugins-official"]=false'; hit 祕書未啟用 FAIL 5
base; rm "$CH/access.json"; hit 無access FAIL 7
base; echo '{壞' > "$CH/access.json"; hit access壞檔 FAIL 7
base; J "$CH/access.json" '.dmPolicy="pairing"'; hit pairing FAIL 7
base; J "$CH/access.json" '.allowFrom=[]'; hit allowFrom空 FAIL 7
base; J "$CH/access.json" '.allowFrom+=["1"]'; hit allowFrom多人 WARN 7
base; J "$CH/access.json" 'del(.mentionPatterns)'; hit 無觸發字 WARN 7
base; J "$CH/access.json" '.mentionPatterns=["(","\\B@all\\b"]'; run; ok 無效樣式不擋 y "$(has PASS 7.*@all)"
base; J "$CH/access.json" '.groups[].requireMention=false'; hit 免提及 WARN 7
base; J "$CH/access.json" '.mentionPatterns="@all"'; hit 觸發字型別錯 WARN 7; ok 觸發字型別錯.其餘照查 y "$(has PASS 10)"
base; rm -rf "$SEC"; hit 無祕書目錄 FAIL 4
base; git init -q "$SEC"; hit 在repo內 FAIL 4
base; echo '# x' > "$SEC/AGENTS.md"; hit 缺AGENTS段 WARN 4
base; rm "$SEC/data/internal.md"; hit 缺internal WARN 8
base; sedf '/Discord bot user ID/d' "$SEC/data/internal.md"; hit 缺botID WARN 8
base; sedf 's/alice.w/ /' "$SEC/data/internal.md"; hit 缺Discord名 WARN 8
base; sedf "s/$UID1/ /" "$SEC/data/internal.md"; hit 缺負責人ID WARN 8
base; echo '| <待填> |' >> "$SEC/data/internal.md"; hit 殘留佔位 WARN 8
base; chmod 644 "$SEC/data/external.md"; hit 登錄權限 WARN 8
base; printf '1 1 /usr/bin/claude --channels %s\n2 1 node /x/cli.js --channels %s\n' "$DCC" "$DCC" > "$W/ps"; hit 兩個接收 FAIL 10
base; echo "1 1 claude --channels $TGC" > "$W/ps"; hit 未帶discord FAIL 10
base; echo "1 1 claude --channels $DCC $TGC" > "$W/ps"; run; ok 順序不拘.無FAIL 0 "$(grep -c '^FAIL' "$W/out")"
base; rm "$H/.bashrc"; hit 缺入口 WARN 4; ok 缺入口.附定義 1 "$(grep -c 'claude-im() { bun -e' "$W/out")"
base; echo "alias claude-im='cd ~/secretary && claude'" > "$H/.bashrc"; hit 舊入口 WARN 4
base; cp "$H/.bashrc" "$H/.zshrc"; echo "alias claude-im='old'" > "$H/.bashrc"; hit 入口任一份舊即警告 WARN 4
base; echo "1 1 claude --channels $DCC" > "$W/ps"; J "$SEC/.claude/settings.json" '.enabledPlugins["telegram@claude-plugins-official"]=false'; run; ok 只Discord.順序不擋 0 $rc
base; : > "$W/ps"; hit 無接收 INFO 10
base; echo "1 1 bash -c claude --channels $DCC" > "$W/ps"; run; ok 不誤中shell y "$(has INFO 10)"
base; DISCORD_STATE_DIR=/x hit 環境變數 FAIL 10
# 執行中的 server：以同名參數的 sleep 代替
srv() { mkdir -p "$1"; (cd "$1" && exec -a "bun server.ts" sleep 300) & BG+=($!); sleep 1.2; }
base; mt -3600 "$V/server.ts"; srv "$V"; hit server正常 PASS '10.驗證 執行中'
touch "$V/server.ts"; mt 5 "$V/server.ts"; hit 早於補丁 FAIL 10; kill "${BG[0]}"; BG=()
base; srv "$H/.claude/plugins/cache/claude-plugins-official/discord/0.0.5"; hit 舊版路徑 FAIL 10
ok 全程不外洩 0 "$(grep -cE "$TOK|$UID1|$CHAN" "$W/all")"
echo "check-setup：通過 ${pass}，失敗 $fail"; [ $fail -eq 0 ]
