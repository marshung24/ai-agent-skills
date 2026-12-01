// Telegram 的啟動前檢查：由 IM 統一啟動器（launch.ts）在帶起 Telegram 前呼叫
//
// 使用情境：結束孤兒 Telegram server（僅 Unix）、補回 stdin 補丁（官方 plugin 更新會蓋掉），並找出仍佔用 Telegram 的既有 session
// 輸出：--describe 印 plugin=、contract=；檢查時訊息走 stderr、一行一件，偵測到既有 session 時 stdout 印其 PID
// 結束碼：0 可帶起（含已自動修復、取不到程序資訊）／20 已有 session 佔用 Telegram；本檔不回 10，Telegram 不涉核准安全
//
// 用法：bun prestart.ts --describe | bun prestart.ts <祕書目錄>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { alive, HOME, installPaths, IS_WIN, listProcs, mentionsClaude, procCwd, realDir, terminate } from "./im-lib.ts";

const TG = "telegram@claude-plugins-official";
if (process.argv[2] === "--describe") { console.log(`plugin=${TG}\ncontract=2`); process.exit(0); }

const LOCK = join(HOME, ".claude", "channels", "telegram", "data", "telegram.lock");
const procs = listProcs();
if (!procs) console.error("取不到程序清單，未檢查孤兒與既有 Telegram session");

// 孤兒：只結束 PPID 1、指令含 server.ts、工作目錄為 Telegram 安裝目錄者；它會搶走新 session 的入站，有父程序的不動
// DECISION: 未採 Windows 自動結束，因無收養語意、取不到工作目錄且無優雅結束
if (procs && !IS_WIN) {
  const dirs = new Set(installPaths(TG).map(realDir));
  for (const p of procs) {
    if (p.ppid !== 1 || !p.cmd.includes("server.ts")) continue;
    const cwd = procCwd(p.pid);
    if (!cwd || !dirs.has(cwd)) continue;
    if (terminate(p.pid)) console.error(`已結束孤兒 Telegram server（PID ${p.pid}）`);
    else console.error(`孤兒 Telegram server（PID ${p.pid}）無法結束，請手動 kill`);
  }
}

// stdin 補丁：讓 server 在 session 結束時自行退出，從源頭避免孤兒；補不回只警告
const patcher = join(import.meta.dir, "patch-stdin-exit.ts");
if (spawnSync(process.execPath, [patcher, "--apply"], { stdio: "ignore" }).status !== 0) {
  console.error(`Telegram 的 stdin 補丁補不回，結束 session 後可能留下孤兒 server：跑 bun ${patcher} --check 看原因`);
}

// 既有佔用：鎖檔持有者仍在且有存活的父程序（非孤兒）→ 往上找它所屬的 claude，回報給啟動器併入重複啟動的處理
let pid = NaN;
try { pid = Number(readFileSync(LOCK, "utf8").trim()); } catch {}
if (!procs || !Number.isInteger(pid) || pid <= 0 || !alive(pid)) process.exit(0);
const byPid = new Map(procs.map(p => [p.pid, p]));
const holder = byPid.get(pid);
if (!holder || !holder.cmd.includes("server.ts")) process.exit(0);
if (holder.ppid <= 1 || !byPid.has(holder.ppid)) {
  if (IS_WIN) console.error(`孤兒 Telegram server（PID ${pid}）佔住鎖，新 session 會收不到 Telegram：請在工作管理員結束它`);
  process.exit(0);
}
let owner = pid;
for (let p = byPid.get(pid); p && p.pid > 1; p = byPid.get(p.ppid)) {
  if (mentionsClaude(p.cmd)) { owner = p.pid; break; }
}
console.error(`Telegram 仍由 PID ${owner} 的 session 接收`);
console.log(owner);
process.exit(20);
