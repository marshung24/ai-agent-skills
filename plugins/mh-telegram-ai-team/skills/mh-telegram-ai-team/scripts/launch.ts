// IM 祕書 session 統一啟動器：一次帶起祕書目錄已啟用的 IM 平台；各平台的啟動前檢查交給該平台 skill 的 scripts/prestart.ts
//
// 使用情境：以 claude-im 取代直接下 claude --channels；每個 *-ai-team skill 各帶一份相同的本檔，版本較高的一份接手執行
// 輸入：MH_IM_SECRETARY_DIR（預設 ~/secretary；相容 MH_DC_SECRETARY_DIR）下 .claude/settings.json 的 enabledPlugins；
//       installed_plugins.json 中名稱符合 *-ai-team@* 的 plugin
// 結束碼：2 祕書目錄不存在或設定檔無法解析／3 已有接收 session 而未啟動／127 缺 claude；其餘為 claude 的結束碼
//
// 用法：bun launch.ts [claude 參數…]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readSync } from "node:fs";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { alive, cliArgv, HOME, installed, IS_WIN, isClaudeCli, listProcs, procStart, terminate } from "./im-lib.ts";

const LAUNCHER_VERSION = 2;
const PRESTART_CONTRACT = 2;

// skillDirs — 已安裝的 *-ai-team skill：[skill 名稱, skill 目錄]
function skillDirs(): [string, string][] {
  return Object.entries(installed() ?? {}).flatMap(([k, v]) => {
    const m = k.match(/^([^@]+-ai-team)@/);
    const p = v?.[0]?.installPath;
    return m && p ? [[m[1], join(p, "skills", m[1])] as [string, string]] : [];
  });
}

// pickNewer — 其他 skill 的啟動器版本較高時回傳其路徑，否則 null
function pickNewer(): string | null {
  const self = resolve(import.meta.path);
  let best: string | null = null, bv = LAUNCHER_VERSION;
  for (const [, d] of skillDirs()) {
    const f = resolve(d, "scripts", "launch.ts");
    if (f === self || !existsSync(f)) continue;
    const v = Number(readFileSync(f, "utf8").match(/^const LAUNCHER_VERSION = (\d+);/m)?.[1]);
    if (v > bv) { best = f; bv = v; }
  }
  return best;
}

// readLine — 同步讀終端機一行（不改 stdin 狀態，之後 claude 照常接手終端機）
function readLine(): string {
  const buf = Buffer.alloc(1); let s = "";
  try { while (readSync(0, buf, 0, 1, null) === 1 && buf[0] !== 10) s += String.fromCharCode(buf[0]); } catch {}
  return s.trim();
}

async function main(): Promise<number> {
  // 選版：交給版本較高的一份，接手標記避免來回轉交
  if (!process.env.MH_IM_LAUNCHER_HANDOFF) {
    const newer = pickNewer();
    if (newer) { process.env.MH_IM_LAUNCHER_HANDOFF = "1"; await import(newer); return -1; }
  }

  const claudeArgv = cliArgv("claude", []);
  if (!claudeArgv) { console.error("缺 claude（或無法解析 Windows 的 claude.cmd 入口）"); return 127; }

  const secDir = process.env.MH_IM_SECRETARY_DIR || process.env.MH_DC_SECRETARY_DIR || join(HOME, "secretary");
  try { process.chdir(secDir); } catch { console.error(`祕書目錄不存在：${secDir}`); return 2; }

  // 已啟用的平台：沒有設定檔視為都沒啟用，壞掉的設定檔不猜
  const SET = join(".claude", "settings.json");
  let enabledPlugins: Record<string, unknown> = {};
  if (existsSync(SET)) {
    let s: any;
    try { s = JSON.parse(readFileSync(SET, "utf8")); } catch {}
    if (!s || typeof s !== "object" || Array.isArray(s)) { console.error(`設定檔無法解析：${join(secDir, SET)}`); return 2; }
    enabledPlugins = s.enabledPlugins ?? {};
  }

  // 各平台啟動前檢查：依 prestart 結束碼決定帶起、停用或列入重複清單
  const channels: string[] = [], off: string[] = [], running = new Set<number>();
  for (const [name, d] of skillDirs()) {
    const p = join(d, "scripts", "prestart.ts");
    if (!existsSync(p)) continue;
    const desc = spawnSync(process.execPath, [p, "--describe"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).stdout ?? "";
    const key = desc.match(/^plugin=(.+)$/m)?.[1];
    if (!key) { console.error(`${name} 的 prestart.ts 未宣告平台，略過`); continue; }
    if (enabledPlugins[key] !== true) continue;
    // 契約版本不符只警告、照常執行，帶不帶得起仍依結束碼
    if (desc.match(/^contract=(.+)$/m)?.[1] !== String(PRESTART_CONTRACT)) {
      console.error(`${name} 的 prestart 契約版本與啟動器不符，照常嘗試；有異常請更新兩個 *-ai-team skill`);
    }
    const r = spawnSync(process.execPath, [p, secDir], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    if (r.status === 0) channels.push(`plugin:${key}`);
    else if (r.status === 20) {
      channels.push(`plugin:${key}`);
      for (const x of (r.stdout ?? "").split(/\s+/)) if (/^\d+$/.test(x)) running.add(Number(x));
    } else {
      if (r.status !== 10) console.error(`本次停用 ${key}：${name} 的 prestart 異常（結束碼 ${r.status ?? "訊號"}）`);
      off.push(key);
    }
  }

  // 重複啟動：同使用者下執行中帶 --channels 且含本次任一平台的 claude；取不到程序清單時警告後照常啟動
  if (channels.length) {
    const procs = listProcs(true);
    if (!procs) console.error("取不到程序清單，未檢查是否已有接收 session");
    for (const p of procs ?? []) {
      if (p.pid !== process.pid && isClaudeCli(p.cmd) && / --channels /.test(` ${p.cmd} `) && channels.some(c => p.cmd.includes(c))) running.add(p.pid);
    }
  }
  if (running.size) {
    const pids = [...running].sort((a, b) => a - b);
    const info = pids.map(p => `PID ${p}（啟動於 ${procStart(p)}）`).join("");
    // DECISION: 未採 Windows 自動結束，因強殺會留下孤兒與未落盤資料
    if (IS_WIN) {
      console.error(`已有接收 session：${info}，未啟動；請回該終端機結束它後再執行 claude-im`); return 3;
    }
    if (!process.stdin.isTTY || !process.stderr.isTTY) {
      console.error(`已有接收 session：${info}，未啟動；要改用新的請先結束：kill ${pids.join(" ")}`); return 3;
    }
    process.stderr.write(`已有接收 session：${info}，要結束它改用這個嗎？[y/N] `);
    if (!/^(y|yes)$/i.test(readLine())) { console.error("未啟動；既有 session 照常執行"); return 3; }
    // DECISION: 未採 kill -9，因強制結束會留下孤兒與未寫回的資料庫
    pids.forEach(terminate);
    let left = pids;
    for (let i = 0; i < 10 && left.length; i++) { Bun.sleepSync(1000); left = left.filter(alive); }
    if (left.length) { console.error(`PID ${left.join(" ")} 10 秒內未結束，未啟動；請手動結束後再執行 claude-im`); return 3; }
  }

  // 使用者參數放在 --channels 之前，避免被當成平台清單；停用設定放在其後，重複的 --settings 以最後一個為準
  const argv = [...process.argv.slice(2)];
  if (off.length) argv.push("--settings", JSON.stringify({ enabledPlugins: Object.fromEntries(off.map(k => [k, false])) }));
  if (channels.length) argv.push("--channels", ...channels);
  else console.error("未啟用任何 IM 平台，以一般 session 啟動");

  // 帶起 claude：接管終端機，啟動器只等它結束；Ctrl+C 由 claude 處理，結束類訊號轉給它
  const child = Bun.spawn([...claudeArgv, ...argv], { stdio: ["inherit", "inherit", "inherit"] });
  process.on("SIGINT", () => {});
  for (const sig of ["SIGTERM", "SIGHUP"] as const) process.on(sig, () => child.kill(sig));
  const code = await child.exited;
  return child.signalCode ? 128 + (constants.signals[child.signalCode] ?? 0) : code;
}

const rc = await main();
if (rc >= 0) process.exit(rc);
