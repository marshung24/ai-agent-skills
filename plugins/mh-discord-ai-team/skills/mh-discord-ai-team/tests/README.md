# 離線測試

> 改了 `scripts/` 下任一腳本，或官方 Discord plugin 更新後要確認補丁仍相容時讀本檔；讀了得到測試範圍、前置與執行方式。全程離線、隔離家目錄，不碰真實安裝、不連 Discord。
>
> 本目錄只供開發期使用，執行期不載入；`SKILL.md` 與 `references/` 不引用本目錄。

## 範圍

| 檔案 | 測什麼 |
|---|---|
| `patch-bridge.test.sh` | `patch-bridge.ts` 的 CLI 契約、狀態判定（未補／已補／不相容）、失敗不改檔與還原 |
| `launch.test.sh` | IM 統一啟動器 `launch.ts`：以兩個 skill 的真實 `prestart.ts` 驗啟動參數、補丁失敗時停用 Discord、孤兒 Telegram server、stdin 補丁補回、鎖檔持有者；以假 prestart 驗結束碼、契約版本、選版與重複啟動（含以 pty 驗互動詢問）；兩個 skill 的 `launch.ts`、`im-lib.ts` 逐字相同 |
| `check-setup.test.sh` | `check-setup.ts` 各步驟的 FAIL／WARN 判定，token 只在請求標頭、不外洩 |
| `im-lib.test.ts` | 共用函式的平台無關判定：Windows 命令列解析、程序清單格式、`claude-im` 兩種 shell 定義及其與兩份 setup.md 一致；入口測試隔離 HOME 與 USERPROFILE |
| `digest-watch.test.ts` | 定時彙報（兩個 skill 共用）：`digest-watch.ts` 的設定驗證、排定時刻與補跑、紀錄清理、三種用途的候選、放行與停止按平台隔離；`answer-log.ts` 的存根寫入、問答配對與不記條件；隔離祕書目錄 |
| `chat-name.test.ts` | `chat-name.ts` 的名稱截斷，以及以假 Discord API 驗頻道／討論串／私訊輸出、未授權與查無的結束碼、token 不外洩；隔離 HOME |
| `patch-pure.test.ts` | 補丁注入的判定函式：放行、核准身分、限速窗邊界 |
| `sim.test.ts`（＋`sim-preload.ts`） | 以假 discord.js 連線、MCP 用戶端驅動原版與補強版 `server.ts`，比對入站、核准、限速、出站行為 |

真實 Discord 的行為不在此驗，屬人工案例（[docs/test-cases.md](../docs/test-cases.md)）。

## 前置

- `bash`、`bun`、`jq`（測試本身用來改設定檔）；`launch.test.sh` 的互動詢問另需 `python3`，沒有就略過該段
- **受測的官方 plugin 目錄**：由 `plugin-dir.sh` 決定，依序取 `MH_DC_PLUGIN_DIR` → marketplace 原始目錄 → 已安裝版本（`installed_plugins.json`）；目錄內須有未補強的 `server.ts`，找不到或已補強時測試回 2（本機已套補丁的安裝版不能拿來測）
- **官方版本**：測試以 0.0.6 為基準，`patch-bridge.test.sh` 遇到其他版本直接失敗，表示補丁錨點要先重新確認
- `sim.test.ts` 需要該目錄有 `node_modules`（官方 server 首次啟動後才會有）；沒有時複製一份到暫存目錄執行 `bun install --frozen-lockfile`，再以 `MH_DC_PLUGIN_DIR` 指過去

## 執行

在本目錄執行：

```bash
bash patch-bridge.test.sh
bash launch.test.sh
bash check-setup.test.sh
MH_DC_PLUGIN_DIR=<含 node_modules 的 plugin 目錄> bun test .
```

每支 shell 測試最後印「通過 N，失敗 M」，全過回 0；`bun test` 以 `0 fail` 為過。
