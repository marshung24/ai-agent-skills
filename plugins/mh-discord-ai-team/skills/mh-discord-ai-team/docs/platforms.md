# Discord 平台與橋接層

評估官方 plugin 升版風險、排查時要理解橋接層怎麼運作、或決定補丁要不要退場時讀本檔；讀了得到平台限制、官方 plugin 的實際行為、補丁機制、第三方比較與實測狀態。操作步驟與排查見 [references/setup.md](../references/setup.md)；選型理由見 [design.md](design.md)。

- **資料日期**：2026-11-25，依官方 discord plugin 0.0.6（`server.ts` sha256 前 12 碼 `400387f4dd86`）原始碼、discord.js 14.25.1 與官方文件
- **實測範圍**：補丁與腳本只做離線測試，**真實 bot 尚未實測**
- **數字會變**：上限與速率引用前回原始來源確認

## 目錄

- 平台限制
- 官方 plugin 的行為
- 橋接補丁
- 第三方比較
- 實測
- 來源

## 平台限制

| 項目 | Discord | 影響 |
|---|---|---|
| 單則訊息 | 2,000 字元 | 長訊息要拆段或改附件 |
| 讀訊息內容 | 需 Message Content Intent；未達審核門檻的 bot 可自行開啟 | 沒開收到的訊息沒有內容 |
| 歷史 | API 每次 1–100 則、可分頁 | 官方 plugin 只提供最近 100 則 |
| 全體提及 | 原生 `@everyone`／`@here`，會通知真人 | AI 廣播改用文字 `@all` |
| bot 私訊 | bot 之間不能私訊 | AI 互通只能在頻道 |
| 同 token 多連線 | 不會擋 | 多個 session 會重複處理每則 |
| 訊息 ID | 各方相同 | 可跨 bot 引用 |
| 離線訊息 | 不補送 | 停機期間的觸發只能查歷史 |

## 官方 plugin 的行為

| 面向 | 行為 |
|---|---|
| bot 訊息 | `messageCreate` 第一行丟棄所有 bot 訊息，早於授權判斷；把 bot 加進名單無效 |
| 授權 | 以頻道 ID 為鍵；討論串用父頻道查授權，但送進 session 的 `chat_id` 是討論串自己的 |
| 觸發 | 私訊（限名單）、提及、回覆 bot、`mentionPatterns`。`mentions.has()` 未排除 everyone、here 與角色，所以原生 `@everyone` 不必設樣式也會觸發 |
| 入站欄位 | `chat_id`、`message_id`、`user`、`user_id`、`ts`、附件清單；沒有回覆對象、頻道種類與父頻道 |
| 編輯 | 只監聽新訊息，編輯不產生入站 |
| 出站限制 | 目標須為已授權頻道或名單內的私訊；未綁觸發的聊天室 |
| 歷史 | `fetch_messages` 只收頻道與則數（≤ 100），輸出只有 username |
| 開討論串 | `create_thread`（0.0.6 有）只收父頻道、標題（≤ 100 字元）、可選起點訊息；只開文字／公告頻道的公開討論串，沒有論壇貼文、標籤、icon、封存或鎖串；需 Create Public Threads；串內沿用父頻道的提及要求 |
| 工具核准 | 提示私訊給 `allowFrom` 每個人；按鈕會驗名單，文字 `yes <碼>` 不驗 |
| 設定檔 | 每則入站重讀 `access.json`；寫回時只保留已知鍵 |
| 生命週期 | server 是 Claude Code 子行程，session 結束即停 |
| 更新 | 官方 marketplace 預設自動更新；版本號變了才換成新目錄，下次啟動或 `/reload-plugins` 載入 |

## 橋接補丁

`scripts/patch-bridge.ts` 以整行原文為錨點改寫，各錨點須恰一處且順序符合才動；先寫暫存檔、確認三處都在才替換。標記為 `mh-discord-ai-team:patch v<版> P<n>`，判定純函式放在 `pure begin`／`pure end` 之間，可單獨抽出測試。

| 補丁 | 位置 | 內容 |
|---|---|---|
| P1 | 丟棄 bot 的那一行 | 自己、webhook 丟棄；其他 bot 在非私訊且本文 @ 自己（Discord 也解析為提及）或命中樣式時，照真人的流程走 |
| P2 | 文字核准的判斷式 | 發話者須在 `allowFrom` |
| P3 | 通過授權之後、文字核准之前 | 非 `allowFrom` 者 60 秒 5 則、3600 秒 60 則，跨頻道合計，存記憶體 |

- **升版時**：先跑 `--check`；回 3 表示錨點變了，比對新版 `server.ts` 後更新補丁並升標記版本
- **退場條件**：上游提供 bot 放行、核准身分檢查與限速時，改用官方設定並移除補丁。相關上游 issue：936、1153、1598、5468（bot 互通）、6323（多 session）、2231（私訊回覆）、3140 與 5382（連線）

## 第三方比較

2026-11-25 搜尋並讀原始碼；沒有可直接採用者。

| 專案 | 做法 | 不採原因 |
|---|---|---|
| kv100/claude-discord-supercharged | 每個討論串另起 Claude 程序 | 不是同一 session 的祕書模型，2026-04 後停更 |
| Bentlybro/claude-discord-channel | 對官方副本打補丁（0.0.4） | 預設禁止回覆 bot |
| sleepo581/claude-discord-channel | fork，`allowBots` 名單 | 不在 channels 核准清單，每次啟動需開發旗標 |
| dsieczko/claude-discord-bot-to-bot | fork | 同上，且停更 |
| danielfbm/claude-discord-multisession | fork 加多 session 常駐程序 | 同上，功能遠超需求 |

## 實測

真實 bot 尚未進行。要驗的項目：bot 互通、觸發矩陣、雙平台同啟、runtime 是否採納非負責人的文字核准、私訊收發與重啟後主動私訊、2,000 字元分段與附件。

離線已驗（2026-11-25，Claude Code 2.1.332）：

| 項目 | 結果 |
|---|---|
| 以假連線驅動原版 server | 丟棄所有 bot 訊息；非負責人回覆 bot `yes <碼>` 會送出核准事件 |
| 以假連線驅動補強版 server | 其他 bot 只有本文 @ 與觸發字入站；非負責人核准不成立；限速依 60 秒 5 則、3600 秒 60 則 |
| `--settings` 停用 plugin | 有效；重複的 `--settings` 以最後一個為準 |
| 腳本以 bun 執行（2026-12-01） | Linux 離線測試全過；原生 Windows、macOS 未實測 |

## 來源

- 官方：[discord plugin](https://github.com/anthropics/claude-plugins-official/tree/main/external_plugins/discord)、[channels](https://code.claude.com/docs/en/channels)、[channels reference](https://code.claude.com/docs/en/channels-reference)、[plugin loading](https://code.claude.com/docs/en/plugins/loading)
- discord.js：[MessageMentions 14.25.1](https://github.com/discordjs/discord.js/blob/14.25.1/packages/discord.js/src/structures/MessageMentions.js)
- Discord：[Message](https://docs.discord.com/developers/resources/message)、[Gateway](https://docs.discord.com/developers/events/gateway)
