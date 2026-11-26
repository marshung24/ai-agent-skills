#!/usr/bin/env bash
# 印出受測的官方 Discord plugin 目錄：MH_DC_PLUGIN_DIR 優先，其次 marketplace 原始目錄，最後已安裝版本
# 測試需要未補強的原版；找不到 server.ts，或該檔已被本 skill 補強時回 2
d=${MH_DC_PLUGIN_DIR:-}
[ -n "$d" ] || d=$HOME/.claude/plugins/marketplaces/claude-plugins-official/external_plugins/discord
if [ ! -f "$d/server.ts" ] && [ -z "${MH_DC_PLUGIN_DIR:-}" ] && command -v jq >/dev/null 2>&1 \
   && [ -f "$HOME/.claude/plugins/installed_plugins.json" ]; then
  d=$(jq -r '.plugins["discord@claude-plugins-official"][0].installPath // empty' "$HOME/.claude/plugins/installed_plugins.json")
fi
[ -f "$d/server.ts" ] || { echo "找不到官方 server.ts：${d}（以 MH_DC_PLUGIN_DIR 指定）" >&2; exit 2; }
if grep -q 'mh-discord-ai-team:patch' "$d/server.ts"; then
  echo "$d/server.ts 已補強，測試需要原版（以 MH_DC_PLUGIN_DIR 指向未補強的副本）" >&2; exit 2
fi
printf '%s\n' "$d"
