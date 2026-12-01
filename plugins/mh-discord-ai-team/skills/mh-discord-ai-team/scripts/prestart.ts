// Discord 的啟動前檢查：由 IM 統一啟動器（launch.ts）在帶起 Discord 前呼叫
//
// 使用情境：官方 plugin 更新後橋接補丁會消失，每次啟動都先檢查並補回；補不回時本次停用 Discord
// 輸出：--describe 印 plugin=、contract=；檢查時訊息走 stderr、一行一件
// 結束碼：0 補丁在位（含已補回）／10 補丁不在位且無法補回，本次停用 Discord
//
// 用法：bun prestart.ts --describe | bun prestart.ts <祕書目錄>
import { spawnSync } from "node:child_process";
import { join } from "node:path";

if (process.argv[2] === "--describe") {
  console.log("plugin=discord@claude-plugins-official\ncontract=2");
  process.exit(0);
}

const r = spawnSync(process.execPath, [join(import.meta.dir, "patch-bridge.ts"), "--apply"], { stdio: ["ignore", "ignore", "inherit"] });
if (r.status === 0) process.exit(0);
// DECISION: 未採只警告，因頻道成員可送出核准事件
console.error(`本次停用 Discord（自帶的 --settings 本次不生效）：橋接補丁不在位且無法補回，跑 bun ${join(import.meta.dir, "check-setup.ts")} 看原因`);
process.exit(10);
