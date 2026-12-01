#!/usr/bin/env bash
# 檢查腳本測試（TC17）：隔離家目錄，假 curl／ps 控制外部回應，逐一注入 FAIL／WARN 條件
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$("$HERE/plugin-dir.sh")/server.ts || exit 2
S=$HERE/../scripts/check-setup.sh
P=${S%/*}/patch-bridge.sh
W="$(mktemp -d)"; BG=(); trap 'for p in ${BG[@]+"${BG[@]}"}; do kill "$p" 2>/dev/null; done; rm -rf "$W"' EXIT; pass=0; fail=0
TOK=FAKETOKEN.abc.def; UID1=184695080709324800; CHAN=846209781206941736
ok() { if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); printf 'FAIL %s：期望 %s 得到 %s\n' "$1" "$2" "$3"; fi; }
mkdir -p "$W/bin"; REALPS="$(command -v ps)"
cat > "$W/bin/curl" <<C
#!/usr/bin/env bash
echo "\$*" >> "$W/curl.argv"; in="\$(cat)"; echo "\$in" >> "$W/curl.stdin"
case "\$in" in *applications/@me*) cat "$W/app" ;; *) cat "$W/me" ;; esac
C
cat > "$W/bin/ps" <<C
#!/usr/bin/env bash
case "\$*" in *-A*) cat "$W/ps" ;; *) exec "$REALPS" "\$@" ;; esac
C
chmod +x "$W/bin/curl" "$W/bin/ps"
TGC=plugin:telegram@claude-plugins-official; DCC=plugin:discord@claude-plugins-official
base() { # 全部正確的起點
  H=$W/home; rm -rf "$H"; V=$H/.claude/plugins/cache/claude-plugins-official/discord/0.0.6; SEC=$H/secretary; CH=$H/.claude/channels/discord
  mkdir -p "$V" "$SEC/.claude" "$SEC/data" "$CH"; cp "$SRC" "$V/server.ts"; "$P" --apply --file "$V/server.ts" >/dev/null
  echo "{\"plugins\":{\"discord@claude-plugins-official\":[{\"installPath\":\"$V\"}]}}" > "$H/.claude/plugins/installed_plugins.json"
  echo '{"enabledPlugins":{}}' > "$H/.claude/settings.json"
  echo '{"enabledPlugins":{"telegram@claude-plugins-official":true,"discord@claude-plugins-official":true}}' > "$SEC/.claude/settings.json"
  echo "DISCORD_BOT_TOKEN=$TOK" > "$CH/.env"; chmod 600 "$CH/.env"
  echo "{\"dmPolicy\":\"allowlist\",\"allowFrom\":[\"$UID1\"],\"groups\":{\"$CHAN\":{\"requireMention\":true,\"allowFrom\":[]}},\"mentionPatterns\":[\"\\\\B@all\\\\b\"]}" > "$CH/access.json"
  printf '## Discord AI 團隊\n- 資料目錄 `data/`\n' > "$SEC/AGENTS.md"
  printf '%s\n' '# 己方' '' '> <說明>' '' '## 祕書' '' '| 欄位 | 值 |' '|---|---|' '| bot username | @a_bot |' '| Discord bot username | alice-max |' '| Discord bot user ID | 1190000000000000000 |' '' '## 負責人' '' '| user ID | username | 暱稱 | Discord user ID | Discord username | Discord 私訊頻道 ID |' '|---|---|---|---|---|---|' "| 412222222 | @alice | A | $UID1 | alice.w | |" > "$SEC/data/internal.md"
  printf '# 外部\n' > "$SEC/data/external.md"; chmod 600 "$SEC"/data/*.md
  printf '{"id":"1190","username":"a.dc"}\n200' > "$W/me"; printf '{"flags":524288,"bot_public":false}\n200' > "$W/app"
  echo "123 /usr/bin/claude --channels $TGC $DCC" > "$W/ps"; : > "$W/curl.argv"; : > "$W/curl.stdin"
  sed -n '/^alias claude-im=/p' "$S" > "$H/.bashrc"
}
run() { env -u DISCORD_BOT_TOKEN PATH="$W/bin:$PATH" HOME="$H" "$S" "$@" >"$W/out" 2>"$W/err"; rc=$?; cat "$W/out" >> "$W/all"; }
has() { grep -qE "^$1 +$2" "$W/out" && echo y || echo n; }
hit() { run; ok "$1.$2" y "$(has "$2" "$3")"; ok "$1.結束碼" "$([ "$2" = FAIL ] && echo 1 || echo 0)" "$rc"; }
J() { jq "$2" "$1" > "$W/j" && cat "$W/j" > "$1"; }
# sedf <sed 指令> <檔>：就地改寫，避開 GNU／BSD sed -i 語法差異
sedf() { sed "$1" "$2" > "$W/e" && cat "$W/e" > "$2"; }
# mt <秒差> <檔>：把修改時間設為現在加秒差，避開 GNU／BSD touch -d 語法差異
mt() { perl -e '$t = time + $ARGV[0]; utime $t, $t, $ARGV[1]' "$1" "$2"; }

base; tree() { (cd "$H" && find . -type f -exec sha256sum {} + | sort | sha256sum); }; t0="$(tree)"; run
ok 全對.無FAIL 0 "$(grep -c '^FAIL' "$W/out")"; ok 全對.無WARN 0 "$(grep -c '^WARN' "$W/out")"; ok 全對.結束碼 0 $rc; ok 全對.唯讀 "$t0" "$(tree)"; ok 全對.stderr空 0 "$(wc -c <"$W/err" | tr -d ' ')"
ok 全對.排序 "$(awk '{print $2+0}' "$W/out")" "$(awk '{print $2+0}' "$W/out" | sort -n)"
ok 不外洩.argv 0 "$(grep -c "$TOK" "$W/curl.argv")"; ok token經stdin y "$(grep -q "$TOK" "$W/curl.stdin" && echo y)"
base; run --offline; ok offline不連外 0 "$(wc -l <"$W/curl.argv" | tr -d ' ')"; ok offline.結束碼 0 $rc
run --nope; ok 參數錯誤 2 $rc

base; rm "$CH/.env"; hit 無token FAIL 6; ok 無token.ASK y "$(has ASK 2)"
base; chmod 644 "$CH/.env"; hit env權限 FAIL 6
base; printf '{}\n401' > "$W/me"; hit 401 FAIL 6
base; printf '\n000' > "$W/me"; hit 逾時 WARN 6
base; printf '{}\n500' > "$W/app"; hit 應用查不到 WARN 3
base; printf '{"flags":0,"bot_public":false}\n200' > "$W/app"; hit intent關 FAIL 3
base; printf '{"flags":262144,"bot_public":false}\n200' > "$W/app"; run; ok intent核准版 y "$(has PASS 3)"
base; printf '{"flags":524288,"bot_public":true}\n200' > "$W/app"; hit public開 INFO 3
base; echo '{"plugins":{}}' > "$H/.claude/plugins/installed_plugins.json"; hit 未安裝 FAIL 5
base; cp "$SRC" "$V/server.ts"; hit 未補強 FAIL 5; ok 未補強訊息 y "$(grep -q '不在位' "$W/out" && echo y)"
base; echo x > "$V/server.ts"; hit 不相容 FAIL 5; ok 不相容訊息 y "$(grep -q '不相容' "$W/out" && echo y)"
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
base; rm -rf "$SEC"; hit 無祕書目錄 FAIL 4
base; git init -q "$SEC"; hit 在repo內 FAIL 4
base; echo '# x' > "$SEC/AGENTS.md"; hit 缺AGENTS段 WARN 4
base; rm "$SEC/data/internal.md"; hit 缺internal WARN 8
base; sedf '/Discord bot user ID/d' "$SEC/data/internal.md"; hit 缺botID WARN 8
base; sedf 's/alice.w/ /' "$SEC/data/internal.md"; hit 缺Discord名 WARN 8
base; sedf "s/$UID1/ /" "$SEC/data/internal.md"; hit 缺負責人ID WARN 8
base; echo '| <待填> |' >> "$SEC/data/internal.md"; hit 殘留佔位 WARN 8
base; chmod 644 "$SEC/data/external.md"; hit 登錄權限 WARN 8
base; printf '1 /usr/bin/claude --channels %s\n2 node /x/cli.js --channels %s\n' "$DCC" "$DCC" > "$W/ps"; hit 兩個接收 FAIL 10
base; echo "1 claude --channels $TGC" > "$W/ps"; hit 未帶discord FAIL 10
base; echo "1 claude --channels $DCC $TGC" > "$W/ps"; run; ok 順序不拘.無FAIL 0 "$(grep -c '^FAIL' "$W/out")"
base; rm "$H/.bashrc"; hit 缺別名 WARN 4; ok 缺別名.附定義 1 "$(grep -c 'alias claude-im=' "$W/out")"
base; echo "alias claude-im='cd ~/secretary && claude'" > "$H/.bashrc"; hit 舊別名 WARN 4
base; echo "alias claude-im='old'" > "$H/.bashrc"; sed -n '/^alias claude-im=/p' "$S" > "$H/.zshrc"; hit 別名任一份舊即警告 WARN 4
base; echo "1 claude --channels $DCC" > "$W/ps"; J "$SEC/.claude/settings.json" '.enabledPlugins["telegram@claude-plugins-official"]=false'; run; ok 只Discord.順序不擋 0 $rc
base; : > "$W/ps"; hit 無接收 INFO 10
base; echo "1 bash -c claude --channels $DCC" > "$W/ps"; run; ok 不誤中shell y "$(has INFO 10)"
base; DISCORD_STATE_DIR=/x hit 環境變數 FAIL 10
# 執行中的 server：以同名參數的 sleep 代替
srv() { mkdir -p "$1"; (cd "$1" && exec -a "bun server.ts" sleep 300) & BG+=($!); sleep 1.2; }
base; mt -3600 "$V/server.ts"; srv "$V"; hit server正常 PASS '10.驗證 執行中'
touch "$V/server.ts"; mt 5 "$V/server.ts"; hit 早於補丁 FAIL 10; kill "${BG[0]}"; BG=()
base; srv "$H/.claude/plugins/cache/claude-plugins-official/discord/0.0.5"; hit 舊版路徑 FAIL 10
ok 全程不外洩 0 "$(grep -cE "$TOK|$UID1|$CHAN" "$W/all")"
echo "check-setup：通過 ${pass}，失敗 $fail"; [ $fail -eq 0 ]
