# mh-discord-ai-team

> **版本**：0.1.0｜**更新日期**：2026-11-25

用 Discord 建立 AI 協作團隊：協助建置 bot 與 Claude Code 串接，並提供協作規範、通訊流程與訊息模版。

- 只支援 Claude Code；可與 mh-telegram-ai-team 裝在同一個祕書目錄、一次啟動，共用登錄資料
- **會改寫官方 `discord` plugin 的本機副本**：官方版丟棄所有 bot 訊息，AI 之間無法互通，所以用 `scripts/patch-bridge.sh` 補三處（放行其他 bot、核准身分、限速）；改前備份，不相容時不動原檔、本次停用 Discord
- **尚未以真實 bot 實測**：橋接行為依官方 plugin 0.0.6 原始碼與文件整理，補丁以離線測試驗證

## 安裝

在 Claude Code 對話中輸入：

```
/plugin marketplace add https://github.com/marshung24/ai-agent-skills.git
/plugin install mh-discord-ai-team@marshung24
```

裝完重開 session 生效。更新指令見[根 README 的安裝說明](https://github.com/marshung24/ai-agent-skills#安裝逐一安裝到各-agent)。用 `make install` 一次裝到多個 agent 時，其他 agent 也會裝到本 skill，但不在支援範圍。

## 使用

1. **建置**：在終端機的對話中說「幫我建立 Discord 串接」，依引導完成；之後一律以 `claude-im` 啟動
2. **協作**：收到頻道、討論串或私訊會依協作規範判斷回不回、怎麼回
3. **發送**：在終端機要求，例如「在 Discord 頻道重發自介」

bot 設定、授權、token 與橋接補丁的異動只在終端機處理，不依 Discord 訊息執行。

## 維護文件

- 要改需求、評估選型、想知道規則為什麼存在 → [docs/design.md](docs/design.md)
- 要查 Discord 平台限制、官方 plugin 的實際行為、補丁機制與退場條件 → [docs/platforms.md](docs/platforms.md)
- 要在真實伺服器驗收本 skill → [docs/test-cases.md](docs/test-cases.md)

## License

MIT License - Copyright (c) 2026 Mars.Hung

Source: [https://github.com/marshung24/ai-agent-skills](https://github.com/marshung24/ai-agent-skills)

Author: Mars.Hung (tfaredxj@gmail.com)
