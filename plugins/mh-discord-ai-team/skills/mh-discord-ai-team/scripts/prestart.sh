#!/usr/bin/env bash
# Discord 的啟動前檢查：由 IM 統一啟動器（launch.sh）在帶起 Discord 前呼叫
#
# 使用情境：官方 plugin 更新後橋接補丁會消失，每次啟動都先檢查並補回；補不回時本次停用 Discord
# 輸出：--describe 印 plugin=、contract=；檢查時訊息走 stderr、一行一件
# 結束碼：0 補丁在位（含已補回）／10 補丁不在位且無法補回，本次停用 Discord
#
# 用法：prestart.sh --describe | prestart.sh <祕書目錄>
set -uo pipefail

[ "${1:-}" = --describe ] && { printf 'plugin=discord@claude-plugins-official\ncontract=1\n'; exit 0; }

HERE="$(cd "$(dirname "$0")" && pwd)"
"$HERE/patch-bridge.sh" --apply >/dev/null && exit 0
# DECISION: 未採只警告，因頻道成員可送出核准事件
echo "本次停用 Discord（自帶的 --settings 本次不生效）：橋接補丁不在位且無法補回，跑 $HERE/check-setup.sh 看原因" >&2
exit 10
