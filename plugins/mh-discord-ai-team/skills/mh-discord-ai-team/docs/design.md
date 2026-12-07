# mh-discord-ai-team 設計文件

> 要改需求、評估選型、或想知道某條規則為什麼存在時讀本檔；讀了得到目標、與 Telegram 版的關係、關鍵取捨、風險與防護。
> 單一事實來源分工（本檔不重複）：執行規則 → [references/collaboration.md](../references/collaboration.md)、[SKILL.md](../SKILL.md)〈不變式〉；建置與排查 → [references/setup.md](../references/setup.md)；平台與補丁 → [platforms.md](platforms.md)；驗收 → [test-cases.md](test-cases.md)；定時彙報（兩個 skill 共用）的設計理由與待驗證 → mh-telegram-ai-team skill 的 `docs/digest-watch.md`（只裝本 skill 時見 repo 的 `plugins/mh-telegram-ai-team/skills/mh-telegram-ai-team/docs/digest-watch.md`）

## 1. 目標與範圍

讓不同負責人的 Claude Code 在 Discord 協作：被點名才工作、權限可控，規則沿用 Telegram 版的祕書模型。與 Telegram 版裝在同一祕書目錄時，本 skill 只負責**資料相容**與**讓 AI 有可判斷的資訊**；用哪個平台溝通、共用資料怎麼用由 AI 決定，不做成流程。選用的定時彙報（背景 watcher 依排定時刻喚醒 AI，只私訊負責人）與 Telegram 版共用設計與腳本。

## 2. 關鍵取捨

| 決定 | 未採 | 理由 |
|---|---|---|
| 對官方 plugin 本機副本打補丁 | fork 或自建 plugin；真人轉貼；輪詢歷史 | fork 不在核准清單，每次啟動需開發旗標；轉貼不算 AI 互通；輪詢每輪耗 token |
| 同儕 bot 不另建名單，靠回應等級把關 | 逐一登錄可放行的 bot | 每位新祕書加入時所有人都要改設定；要收緊可用頻道名單 |
| 其他 bot 只認本文 @ 與觸發字 | 回覆也算觸發 | 互相回覆會形成迴圈 |
| 補丁失效時停用整個 Discord plugin | 只警告；拒絕啟動 | 未補強時頻道成員可送出核准事件，屬安全邊界；拒絕啟動會連其他平台一起斷。證實 Claude runtime 會拒收非核准人的事件時可降為警告 |
| IM 同意綁碼、聊天室、發話者與期限 | 只收終端機同意；補回覆欄位 | 回覆對象不增加核准人的身分證據；只收終端機則負責人不在電腦前無法核准 |
| `internal.md` 同列加 Discord 欄，`external.md` 另立 H2 | 另建資料目錄；各平台各一列 | 己方是同一人，稱呼與職責只寫一次；另成一列會讓 Telegram 檢查誤判 |
| `AGENTS.md` 政策值共用，可揭露來源各自一張 | 另立 Discord 政策段 | 等級與常規授權以 ID 生效，不會自動擴大；可揭露來源沒有 ID 欄，共用會自動放行 |
| 「聯絡管道」只標已驗證與未驗證 | 互認狀態、選管道流程 | 判斷所需的資訊已在登錄上 |

## 3. 風險與防護

| 風險 | 防護 | 強度 |
|---|---|---|
| 官方更新蓋掉補丁 | 啟動前檢查與補回；補不回就停用 Discord | 硬限制 |
| 非負責人核准工具 | 補丁 P2；`allowFrom` 只放負責人 | 硬限制 |
| bot 對話迴圈與洪水 | 補丁 P1、P3；防迴圈判定；正文不帶 @ | 硬限制＋軟限制 |
| 跨聊天室查歷史 | 只用觸發的 `chat_id` | 軟限制：工具只檢查已授權 |
| 跨平台外洩 | 平台分立；可揭露來源各自一張 | 軟限制：同一 session 的 context 無法硬隔離，要隔離須用不同 bot 與 session |
| Prompt injection、冒名、越權 | 沿用 Telegram 版的不變式與任務分級；負責人只認 Discord user ID | 軟限制＋工具權限 |

## 4. 已知限制

- 歷史只有最近 100 則；離線期間的觸發不補送
- 入站看不到回覆對象、頻道種類與父頻道；討論串用自己的 ID 判等級，被邀入串不升等級：第一篇自稱的父頻道無從驗證，繼承會讓開串者替對方放寬授權
- 討論串的分類與 icon 只能寫在標題：開串工具沒有論壇標籤與 icon 參數
- 限速計數存記憶體，重啟歸零
- AI 用量計入執行 bot 的帳號；一個帳號供多人使用是否符合條款未查
