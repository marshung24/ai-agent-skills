# mh-iterative-advancement

> **版本**：1.0.0｜**更新日期**：2026-12-31

迭代推進法：讓 AI 對一個明確工項自主推進，每輪以多角色 Grilling 質詢、修正並驗證，再評估是否需要下一輪，全程留下紀錄。

## 安裝

依使用的 agent 擇一：

**Claude Code**（對話中輸入）

```
/plugin marketplace add https://github.com/marshung24/ai-agent-skills.git
/plugin install mh-iterative-advancement@marshung24
```

**Codex**

```bash
codex plugin marketplace add https://github.com/marshung24/ai-agent-skills.git
codex plugin add mh-iterative-advancement@marshung24
```

**Antigravity（agy）**

```bash
agy plugin install https://github.com/marshung24/ai-agent-skills/tree/main/plugins/mh-iterative-advancement
```

**opencode**

```bash
git clone https://github.com/marshung24/ai-agent-skills.git
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/skills"
cp -r ai-agent-skills/plugins/mh-iterative-advancement/skills/mh-iterative-advancement "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/skills/"
```

裝完重開 session 生效。

要更新時，各家指令見[根 README 的安裝說明](https://github.com/marshung24/ai-agent-skills#安裝逐一安裝到各-agent)。

## 使用

說出**迭代推進的意圖**與**工項**就會啟動，缺工項時會反問：

- 「用迭代推進法完成 docs/spec.md 的設計」（預設最多 3 輪）
- 「自動迭代 5 次，改善登入模組的錯誤處理」（最多 5 輪，可提前結束）
- 「單次迭代檢查這份測試計畫」
- 「繼續上次暫停的迭代」

需求變更、範圍擴張、不可逆操作與重大風險會交由你決定，其餘自主處理。紀錄預設寫在專案的 `.iterations/<run-id>/`，不會自行 commit；不想進版控就把 `.iterations/` 加進 `.gitignore`。

### 角色與搭配

- **角色**：由 AI 每輪依工項挑選，最多 6 個，再隨機加入一名未入選的角色
- **子 Agent**：環境支援時優先使用，各角色並行質詢以節省時間，但 Token 用量較高；不支援則依序進行
- **[mh-external-advisor](https://github.com/marshung24/ai-agent-skills/tree/main/plugins/mh-external-advisor)**：有安裝且已啟用顧問時，Grilling 由顧問協同質詢，重大決策與是否續輪採顧問共識；顧問不可用或額度用盡時，改由 AI 自我 Grilling 並自行決定

> 與 `grilling` 的差別：`grilling` 是 AI 逐題追問**你**；本 skill 是顧問與 AI 扮演的多個角色質詢**成果**，不會逐題等你回答。

## License

MIT License - Copyright (c) 2026 Mars.Hung

Source: [https://github.com/marshung24/ai-agent-skills](https://github.com/marshung24/ai-agent-skills)

Author: Mars.Hung (tfaredxj@gmail.com)
