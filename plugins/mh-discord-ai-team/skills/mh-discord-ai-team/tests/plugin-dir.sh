#!/usr/bin/env bash
# 印出受測的官方 Discord plugin 目錄：MH_DC_PLUGIN_DIR 優先，其次已安裝版本，最後 marketplace 原始目錄；找不到 server.ts 回 2
d=${MH_DC_PLUGIN_DIR:-}
if [ -z "$d" ] && command -v jq >/dev/null 2>&1 && [ -f "$HOME/.claude/plugins/installed_plugins.json" ]; then
  d=$(jq -r '.plugins["discord@claude-plugins-official"][0].installPath // empty' "$HOME/.claude/plugins/installed_plugins.json")
fi
[ -n "$d" ] || d=$HOME/.claude/plugins/marketplaces/claude-plugins-official/external_plugins/discord
[ -f "$d/server.ts" ] || { echo "找不到官方 server.ts：${d}（以 MH_DC_PLUGIN_DIR 指定）" >&2; exit 2; }
printf '%s\n' "$d"
