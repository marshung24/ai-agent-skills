// IM 祕書 session 統一啟動器：一次帶起祕書目錄已啟用的 IM 平台；各平台的啟動前檢查交給該平台 skill 的 scripts/prestart.ts
//
// 使用情境：以 claude-im 取代直接下 claude --channels；每個 *-ai-team skill 各帶一份相同的本檔，版本較高的一份接手執行
// 輸入：祕書目錄（im-lib.ts SECRETARY_DIR）下 .claude/settings.json 的 enabledPlugins；
//       installed_plugins.json 中名稱符合 *-ai-team@* 的 plugin
// 結束碼：2 祕書目錄不存在或設定檔無法解析／3 已有接收 session 而未啟動／127 缺 claude；其餘為 claude 的結束碼
//
// 用法：bun launch.ts [claude 參數…]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readSync } from "node:fs";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { alive, cliArgv, HOME, installed, SECRETARY_DIR, IS_WIN, isClaudeCli, listProcs, procStart, terminate } from "./im-lib.ts";

const LAUNCHER_VERSION = 4;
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

// mergeSettings — 使用者設定加上啟動器的：enabledPlugins 逐鍵合併（啟動器的停用優先）、hooks 同事件的陣列相接，其餘保留使用者的
export function mergeSettings(user: any, ours: any): any {
  const out = { ...user };
  if (ours.enabledPlugins) out.enabledPlugins = { ...(user.enabledPlugins ?? {}), ...ours.enabledPlugins };
  if (ours.hooks) {
    out.hooks = { ...(user.hooks ?? {}) };
    for (const [ev, list] of Object.entries(ours.hooks)) out.hooks[ev] = [...(Array.isArray(user.hooks?.[ev]) ? user.hooks[ev] : []), ...(list as unknown[])];
  }
  return out;
}

async function main(): Promise<number> {
  // 選版：交給版本較高的一份，接手標記避免來回轉交
  if (!process.env.MH_IM_LAUNCHER_HANDOFF) {
    const newer = pickNewer();
    if (newer) { process.env.MH_IM_LAUNCHER_HANDOFF = "1"; await import(newer); return -1; }
  }

  const claudeArgv = cliArgv("claude", []);
  if (!claudeArgv) { console.error("缺 claude（或無法解析 Windows 的 claude.cmd 入口）"); return 127; }

  const secDir = SECRETARY_DIR, userCwd = process.cwd();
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

  // 使用者參數放在 --channels 之前，避免被當成平台清單；停用與 hook 設定合成一個 --settings 放其後
  const argv = [...process.argv.slice(2)];
  const settings: Record<string, unknown> = {};
  if (off.length) settings.enabledPlugins = Object.fromEntries(off.map(k => [k, false]));
  // 定時彙報：任一用途啟用時掛 Stop hook（watcher 不在就要求掛起）並在不帶參數時帶初始 prompt 讓首回合掛起；回答檢核另掛回覆存根 hook
  const watch = join(import.meta.dir, "digest-watch.ts"), answerLog = join(import.meta.dir, "answer-log.ts");
  // 只有 any 的檢查把 stderr 接到終端機，設定無效時啟動當下就看得到原因（只印一次）
  const enabled = (k: string) => spawnSync(process.execPath, [watch, "--enabled", k], { stdio: ["ignore", "ignore", k === "any" ? "inherit" : "ignore"] }).status === 0;
  if (channels.length && existsSync(watch) && existsSync(answerLog) && enabled("any")) {
    const platforms = channels.map(c => c.replace(/^plugin:/, "").split("@")[0]).join(",");
    // exec 形式（command＋args）直接起程序、不經 shell，路徑含 $、反引號或空白都不會被展開
    const hooks: Record<string, unknown> = { Stop: [{ hooks: [{ type: "command", command: "bun", args: [watch, "--stop-hook", "--platforms", platforms] }] }] };
    if (enabled("answers")) hooks.PostToolUse = [{ matcher: "^mcp__plugin_(discord|telegram)_[a-z]+__reply$", hooks: [{ type: "command", command: "bun", args: [answerLog] }] }];
    settings.hooks = hooks;
    if (!argv.length) {
      const d = spawnSync(process.execPath, [watch, "--prompt", "--platforms", platforms], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
      const prompt = (d.stdout ?? "").trim();
      if (prompt) argv.push(prompt);
    }
  }
  if (Object.keys(settings).length) {
    // 使用者自帶 --settings 時合併成一份（重複時只有最後一份生效，分開傳會蓋掉使用者的設定）
    const i = argv.findIndex(a => a === "--settings" || a.startsWith("--settings="));
    if (i < 0) argv.push("--settings", JSON.stringify(settings));
    else {
      const inline = argv[i].startsWith("--settings="), raw = inline ? argv[i].slice(11) : argv[i + 1];
      let user: any;
      try { user = JSON.parse(raw.trim().startsWith("{") ? raw : readFileSync(resolve(userCwd, raw), "utf8")); } catch {}
      if (!user || typeof user !== "object" || Array.isArray(user)) { console.error(`--settings 無法解析，未啟動：${raw ?? "（缺值）"}`); return 2; }
      argv.splice(i, inline ? 1 : 2, "--settings", JSON.stringify(mergeSettings(user, settings)));
    }
  }
  if (channels.length) argv.push("--channels", ...channels);
  else console.error("未啟用任何 IM 平台，以一般 session 啟動");

  // 帶起 claude：接管終端機，啟動器只等它結束；Ctrl+C 由 claude 處理，結束類訊號轉給它
  // 定時彙報的 watcher 長時間閒置在背景，關掉記憶體壓力回收，免它在 session 閒置 30 分鐘後被終止
  const env = existsSync(watch) && channels.length ? { ...process.env, CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP: "1" } : process.env;
  const child = Bun.spawn([...claudeArgv, ...argv], { stdio: ["inherit", "inherit", "inherit"], env });
  process.on("SIGINT", () => {});
  for (const sig of ["SIGTERM", "SIGHUP"] as const) process.on(sig, () => child.kill(sig));
  const code = await child.exited;
  return child.signalCode ? 128 + (constants.signals[child.signalCode] ?? 0) : code;
}

const rc = await main();
if (rc >= 0) process.exit(rc);
