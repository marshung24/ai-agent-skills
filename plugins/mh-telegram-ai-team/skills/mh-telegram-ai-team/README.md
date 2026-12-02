# mh-telegram-ai-team

> **版本**：0.1.1｜**更新日期**：2026-11-24

用 Telegram 建立 AI 協作團隊：協助建置 bot 與 Claude Code 串接，並提供協作規範、通訊流程與訊息模版。

- 目前只支援 Claude Code＋Telegram：Claude Code 端（官方 plugin＋claude-telegram-supercharged）依實測整理；Codex 端（Codex-tg-Bridge）僅文件調查、未實測，不列為支援
- 各 CLI 與 plugin 行為會隨版本變動，套用前以安裝版本的 README 為準

## 安裝

只支援 Claude Code，在對話中輸入：

```
/plugin marketplace add https://github.com/marshung24/ai-agent-skills.git
/plugin install mh-telegram-ai-team@marshung24
```

裝完重開 session 生效。

要更新時，指令見[根 README 的安裝說明](https://github.com/marshung24/ai-agent-skills#安裝逐一安裝到各-agent)。用 `make install` 一次裝到多個 agent 時，其他 agent 也會裝到本 skill，但不在支援範圍。

## 使用

1. **建置**：在終端機的對話中說「幫我建立 Telegram 串接」，依引導建立 bot、設定橋接層與己方登錄檔
2. **協作**：以啟用 Telegram 串接的方式開 session 後，收到群組或私訊會依協作規範判斷回不回、怎麼回
3. **發送**：在終端機明確要求，例如「在 Telegram 群組重發自介」「幫我去 Telegram 問對方進度」
4. **定時彙報（選用）**：要定時收到未處理請求、有問題的已送出回答或合作者回應等級建議的私訊時，在終端機說「幫我啟用定時彙報」，依 setup.md〈定時彙報〉設定；經 `claude-im` 啟動才生效，與 mh-discord-ai-team 共用一份設定與 watcher

協作與發送限已啟用串接的 session。bot 設定、授權與 token 的異動只在終端機處理，不依 Telegram 訊息執行。

## 腳本

`scripts/` 下皆以 `bun <檔案絕對路徑>` 執行（Bash 與 PowerShell 寫法相同）；參數與結束碼以各檔 `-h` 為準；`launch.ts` 參數全數轉給 `claude`、`prestart.ts` 由啟動器呼叫，兩者無 `-h`，看檔頭註解。

| 腳本 | 誰呼叫 | 用途 | 詳見 |
|---|---|---|---|
| `launch.ts` | `claude-im` | 統一啟動器：依祕書目錄已啟用的平台跑各平台 prestart，再帶起 claude；與 mh-discord-ai-team 共用、內容相同 | setup.md〈祕書目錄〉「啟動」 |
| `prestart.ts` | 啟動器 | Telegram 啟動前檢查：補回 stdin 補丁、找出仍佔用 Telegram 的 session；Unix 另結束孤兒 server | setup.md〈排查〉 |
| `check-setup.ts` | AI 建置／排查時 | 唯讀檢查各建置步驟現況 | setup.md〈流程總覽〉「檢查腳本」 |
| `patch-stdin-exit.ts` | prestart、AI 建置時 | 補強強化版 server：MCP 連線關閉時自行結束，不留孤兒 | setup.md〈Claude Code 端〉 |
| `tune-history.ts` | AI 建置時 | 放寬強化版訊息歷史保存上限 | setup.md〈執行紀錄〉「調整保存上限」 |
| `quota.ts` | AI 被問額度時、`log-run.ts` | 查 Claude／Codex 訂閱額度剩餘百分比 | setup.md〈執行紀錄〉「即時查額度」 |
| `log-run.ts` | Stop hook | 每處理完一則 Telegram 入站追加一列執行紀錄 | setup.md〈執行紀錄〉 |
| `clear-history.ts` | 負責人在終端機要求時 | 清除本機訊息歷史，先預覽、加 `--yes` 才刪 | setup.md〈執行紀錄〉「清除訊息歷史」 |
| `digest-watch.ts` | AI 以背景指令掛起、Stop hook、`check-setup.ts` | 定時彙報 watcher：依排定時刻挑批次、結束即喚醒 session；另含批次回報與 Stop hook 子命令；與 mh-discord-ai-team 共用、內容相同 | setup.md〈定時彙報〉 |
| `answer-log.ts` | PostToolUse hook（啟動器掛上） | 回答檢核用：reply 送出後寫回覆存根；與 mh-discord-ai-team 共用、內容相同 | setup.md〈定時彙報〉 |
| `im-lib.ts` | 以上腳本 | 共用函式與程序操作（Unix／Windows 分流）；與 mh-discord-ai-team 共用、內容相同 | — |

## 維護文件

- 要改需求、評估架構或選型、想知道規則為什麼存在 → [docs/design.md](docs/design.md)
- 要查 Telegram 平台限制、橋接層內部行為、多人部署考量 → [docs/platforms.md](docs/platforms.md)
- 要改定時彙報的喚醒、排程、補跑或回答留存設計 → [docs/digest-watch.md](docs/digest-watch.md)（與 mh-discord-ai-team 共用）
- 評估群組要不要啟用話題、排查話題內誤觸發或回錯位置 → [docs/topics.md](docs/topics.md)（離線模擬，未在真實群組實測）
- 改用或並用 Discord → mh-discord-ai-team skill（可與本 skill 裝在同一個祕書目錄、一次啟動）
- 在真實群組驗收本 skill → [docs/test-cases.md](docs/test-cases.md)

## License

MIT License - Copyright (c) 2026 Mars.Hung

Source: [https://github.com/marshung24/ai-agent-skills](https://github.com/marshung24/ai-agent-skills)

Author: Mars.Hung (tfaredxj@gmail.com)
