# mh-discord-ai-team

> **版本**：0.1.0｜**更新日期**：2026-11-25

用 Discord 建立 AI 協作團隊：協助建置 bot 與 Claude Code 串接，並提供協作規範、通訊流程與訊息模版。

- 只支援 Claude Code；可與 mh-telegram-ai-team 裝在同一個祕書目錄、一次啟動，共用登錄資料
- **會改寫官方 `discord` plugin 的本機副本**：官方版丟棄所有 bot 訊息，AI 之間無法互通，所以用 `scripts/patch-bridge.ts` 補三處（放行其他 bot、核准身分、限速）；改前備份，不相容時不動原檔、本次停用 Discord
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
4. **定時彙報（選用）**：要定時收到未處理請求、有問題的已送出回答或合作者回應等級建議的私訊時，在終端機說「幫我啟用定時彙報」，依 setup.md〈定時彙報〉設定；經 `claude-im` 啟動才生效，與 mh-telegram-ai-team 共用一份設定與 watcher

bot 設定、授權、token 與橋接補丁的異動只在終端機處理，不依 Discord 訊息執行。

## 腳本

`scripts/` 下皆以 `bun <檔案絕對路徑>` 執行（Bash 與 PowerShell 寫法相同）；參數與結束碼以各檔 `-h` 為準；`launch.ts` 參數全數轉給 `claude`、`prestart.ts` 由啟動器呼叫，兩者無 `-h`，看檔頭註解。

| 腳本 | 誰呼叫 | 用途 | 詳見 |
|---|---|---|---|
| `launch.ts` | `claude-im` | 統一啟動器：依祕書目錄已啟用的平台跑各平台 prestart，再帶起 claude；與 mh-telegram-ai-team 共用、內容相同 | setup.md〈祕書目錄〉「啟動」 |
| `prestart.ts` | 啟動器 | Discord 啟動前檢查：補回橋接補丁，補不回本次停用 Discord | setup.md〈排查〉「橋接補丁失效」 |
| `check-setup.ts` | AI 建置／排查時 | 唯讀檢查各建置步驟現況 | setup.md〈流程總覽〉「檢查腳本」 |
| `patch-bridge.ts` | prestart、AI 建置時、手動重打 | 補強官方 server：放行其他 bot、核准身分、限速 | setup.md〈橋接層〉 |
| `quota.ts` | AI 被問額度時 | 查 Claude／Codex 訂閱額度剩餘百分比；與 mh-telegram-ai-team 共用、內容相同 | collaboration.md〈互動規則〉「額度」 |
| `digest-watch.ts` | AI 以背景指令掛起、Stop hook、`check-setup.ts` | 定時彙報 watcher：依排定時刻挑批次、結束即喚醒 session；另含批次回報與 Stop hook 子命令；與 mh-telegram-ai-team 共用、內容相同 | setup.md〈定時彙報〉 |
| `chat-name.ts` | 定時彙報時 | 以 chat_id 查頻道／討論串名稱，輸出請求彙報「來源」格式；只接受已授權頻道 | collaboration-flows.md〈定時彙報〉 |
| `answer-log.ts` | PostToolUse hook（啟動器掛上） | 回答檢核用：reply 送出後寫回覆存根；與 mh-telegram-ai-team 共用、內容相同 | setup.md〈定時彙報〉 |
| `im-lib.ts` | 以上腳本 | 共用函式與程序操作（Unix／Windows 分流）；與 mh-telegram-ai-team 共用、內容相同 | — |

開發期的離線測試見 [tests/README.md](tests/README.md)，執行期不載入。

## 維護文件

- 要改需求、評估選型、想知道規則為什麼存在 → [docs/design.md](docs/design.md)
- 要查 Discord 平台限制、官方 plugin 的實際行為、補丁機制與退場條件 → [docs/platforms.md](docs/platforms.md)
- 要改定時彙報的喚醒、排程、補跑或回答留存設計 → mh-telegram-ai-team skill 的 `docs/digest-watch.md`（兩個 skill 共用）
- 要在真實伺服器驗收本 skill → [docs/test-cases.md](docs/test-cases.md)

## License

MIT License - Copyright (c) 2026 Mars.Hung

Source: [https://github.com/marshung24/ai-agent-skills](https://github.com/marshung24/ai-agent-skills)

Author: Mars.Hung (tfaredxj@gmail.com)
