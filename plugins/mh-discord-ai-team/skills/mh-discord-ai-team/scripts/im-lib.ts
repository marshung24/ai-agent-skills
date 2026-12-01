// IM 協作 skill 共用函式：安裝紀錄、檔案行處理、腳本參數，以及唯一依作業系統分流的程序操作
//
// 使用情境：兩個 *-ai-team skill 各帶一份內容相同的本檔（make validate 檢查一致），供同目錄的腳本 import
// 程序操作：Unix 經 PATH 呼叫 ps（測試可替換）；Windows 以 powershell.exe 查 Win32_Process
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export const IS_WIN = process.platform === "win32";
export const HOME = process.env.HOME && !IS_WIN ? process.env.HOME : homedir();
export const INSTALLED = join(HOME, ".claude", "plugins", "installed_plugins.json");
// 祕書目錄：啟動器與各平台檢查共用，以 MH_IM_SECRETARY_DIR 為準、相容各平台舊名，免兩邊看不同路徑
export const SECRETARY_DIR = process.env.MH_IM_SECRETARY_DIR || process.env.MH_DC_SECRETARY_DIR || process.env.MH_TG_SECRETARY_DIR || join(HOME, "secretary");

type Installs = Record<string, { installPath?: string }[]>;

// installed — installed_plugins.json 的 plugins 物件；讀不到或無法解析時為 null
export function installed(): Installs | null {
  try {
    const p = JSON.parse(readFileSync(INSTALLED, "utf8"))?.plugins;
    return p && typeof p === "object" ? p : null;
  } catch { return null; }
}

// installPaths — 指定 plugin 的安裝路徑，去重、保留順序
export function installPaths(key: string): string[] {
  const list = installed()?.[key] ?? [];
  return [...new Set(list.map(x => x?.installPath).filter((x): x is string => !!x))];
}

// latestTelegramServer — cache 內版本號最大的官方 telegram plugin 的 server.ts（強化版安裝與執行的位置）
export function latestTelegramServer(): string {
  const dir = join(HOME, ".claude", "plugins", "cache", "claude-plugins-official", "telegram");
  let vers: string[] = [];
  try { vers = readdirSync(dir); } catch {}
  vers.sort(versionCompare);
  return join(dir, vers.at(-1) ?? "?", "server.ts");
}

// versionCompare — 依數字段比較版本字串，同 sort -V
export function versionCompare(a: string, b: string): number {
  const pa = a.split(/(\d+)/), pb = b.split(/(\d+)/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "", y = pb[i] ?? "";
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    return x < y ? -1 : 1;
  }
  return 0;
}

// usageOf — 腳本檔頭的連續註解行（去掉 `// `），即 -h 的說明
export function usageOf(path: string): string {
  const out: string[] = [];
  for (const l of readFileSync(path, "utf8").split(/\r?\n/)) {
    if (!l.startsWith("//")) break;
    out.push(l.replace(/^\/\/ ?/, ""));
  }
  return out.join("\n");
}

// splitLines — 以檔案原本的換行（CRLF 或 LF）切行，比對時不含 \r，寫回時沿用原換行
export function splitLines(text: string): { lines: string[]; eol: string } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return { lines: text.split(eol), eol };
}

// parsePatchArgs — 補丁類腳本共用參數：[--check | --apply] [--file <路徑>] [-h]；錯誤時印說明並以 2 結束
export function parsePatchArgs(argv: string[], usage: string): { mode: "check" | "apply"; file?: string } {
  let mode: "check" | "apply" = "check", file: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check" || a === "--apply") mode = a === "--check" ? "check" : "apply";
    else if (a === "--file") {
      if (!argv[i + 1]) { console.error("--file 須帶路徑"); process.exit(2); }
      file = argv[++i];
    } else if (a === "-h" || a === "--help") { console.log(usage); process.exit(0); }
    else { console.error(`未知參數：${a}`); console.error(usage); process.exit(2); }
  }
  return { mode, file };
}

// ── 程序操作 ──

// cliArgv — 外部 CLI 的完整 argv；不在 PATH、或 Windows 的 .cmd 入口解析不出 JS 時為 null
// DECISION: 未採經 cmd.exe 執行 .cmd，因 cmd 會重解讀 & | 等字元
export function cliArgv(name: string, args: string[]): string[] | null {
  const p = Bun.which(name);
  if (!p) return null;
  if (!/\.(cmd|bat)$/i.test(p)) return [p, ...args];
  const js = npmShimTarget(p);
  return js ? [Bun.which("node") ?? process.execPath, js, ...args] : null;
}

// npmShimTarget — npm 產生的 .cmd 入口實際執行的 JS（shim 內 "%dp0%\…\x.js"）；不是 npm shim 時為 null
export function npmShimTarget(cmdFile: string): string | null {
  let text = "";
  try { text = readFileSync(cmdFile, "utf8"); } catch { return null; }
  const m = text.match(/"%~?dp0%?\\([^"]+\.[cm]?js)"/i);
  return m ? join(dirname(cmdFile), m[1].replace(/\\/g, "/")) : null;
}

export type Proc = { pid: number; ppid: number; cmd: string };

function run(cmd: string, args: string[]): string | null {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  return r.status === 0 && typeof r.stdout === "string" ? r.stdout : null;
}

function ps(args: string[]): string | null {
  return run("ps", args);
}

function pwsh(script: string): string | null {
  return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
}

// listProcs — 程序清單（PID、父 PID、完整命令列）；sameUser 只列目前使用者（Windows 不分）；取不到時為 null
export function listProcs(sameUser = false): Proc[] | null {
  const out = IS_WIN
    ? pwsh('Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)" }')
    : ps([...(sameUser ? ["-U", String(process.getuid?.())] : ["-A"]), "-ww", "-o", "pid=", "-o", "ppid=", "-o", "args="]);
  return out === null ? null : parseProcs(out);
}

// parseProcs — 解析「PID PPID 命令列」逐行輸出（ps 與 PowerShell 同格式；命令列可能為空）
export function parseProcs(out: string): Proc[] {
  const list: Proc[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s?(.*)$/);
    if (m) list.push({ pid: Number(m[1]), ppid: Number(m[2]), cmd: m[3].trim() });
  }
  return list;
}

// cmdTokens — 命令列拆字；處理 Windows 以雙引號包住的含空白路徑
export function cmdTokens(cmd: string): string[] {
  return [...cmd.matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);
}

// exeBase — 路徑的檔名，去掉 .exe／.cmd，Windows 反斜線也算分隔
export function exeBase(p: string): string {
  return basename(p.replace(/\\/g, "/")).replace(/\.(exe|cmd)$/i, "");
}

// isClaudeCli — 命令列本身是 claude 程式（原生執行檔，或 npm 安裝者由 node 執行 cli.js）
export function isClaudeCli(cmd: string): boolean {
  const t = cmdTokens(cmd);
  let c = exeBase(t[0] ?? "");
  if (c === "node") c = exeBase(t[1] ?? "");
  return c === "claude" || c === "cli.js";
}

// mentionsClaude — 命令列任一字為 claude 程式（往上找所屬 session 時用，含由 shell 執行者）
export function mentionsClaude(cmd: string): boolean {
  return cmdTokens(cmd).some(t => ["claude", "cli.js"].includes(exeBase(t)));
}

// alive — 程序是否存在
export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
}

// terminate — 送 SIGTERM（僅 Unix 使用；Windows 無優雅結束語意，呼叫端不得使用）
export function terminate(pid: number): boolean {
  try { process.kill(pid, "SIGTERM"); return true; } catch { return false; }
}

// procCwd — 程序的工作目錄；Linux 讀 /proc，macOS 用 lsof，Windows 取不到；取不到時為 null
export function procCwd(pid: number): string | null {
  if (IS_WIN) return null;
  try { return readlinkSync(`/proc/${pid}/cwd`); } catch {}
  const out = run("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
  const m = out?.match(/^n(.*)$/m);
  return m ? m[1] : null;
}

// procStart — 程序啟動時間的顯示字串；取不到時為空字串
export function procStart(pid: number): string {
  const out = IS_WIN
    ? pwsh(`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CreationDate.ToString("yyyy-MM-dd HH:mm:ss")`)
    : ps(["-o", "lstart=", "-p", String(pid)]);
  return out?.trim() ?? "";
}

// procAgeSec — 程序已執行秒數（Unix 的 ps etime 為 [[日-]時:]分:秒）；取不到時為 null
export function procAgeSec(pid: number): number | null {
  if (IS_WIN) return null;
  const e = ps(["-o", "etime=", "-p", String(pid)])?.trim();
  if (!e) return null;
  const [d, rest] = e.includes("-") ? e.split("-") : ["0", e];
  return Number(d) * 86400 + rest.split(":").reduce((s, x) => s * 60 + Number(x), 0);
}

// realDir — 解析符號連結後的實際路徑，與 /proc、lsof 回報的工作目錄同基準（macOS /var → /private/var）
export function realDir(p: string): string {
  try { return realpathSync(p); } catch { return p; }
}

// ── 啟動入口 claude-im ──

// IM_JS — 入口 JS：找已安裝 *-ai-team 的 launch.ts 並執行；字串只用反引號，因兩種 shell 以單引號包、PS 5.1 會剝雙引號
const IM_JS = "const f=require(`fs`),p=require(`path`),j=JSON.parse(f.readFileSync(p.join(require(`os`).homedir(),`.claude`,`plugins`,`installed_plugins.json`),`utf8`));for(const[k,v]of Object.entries(j.plugins??{})){const m=k.match(/^([^@]+-ai-team)@/),s=m&&p.join(v[0].installPath,`skills`,m[1],`scripts`,`launch.ts`);if(s&&f.existsSync(s)){let a=process.argv.slice(1);if(a[0]===`--mh-b64`)a=[].concat(JSON.parse(Buffer.from(a[1],`base64`).toString())).map(String);process.argv=[process.argv[0],s,...a];await import(require(`url`).pathToFileURL(s).href);process.exit()}}console.error(`找不到 IM 啟動器（*-ai-team skill 的 launch.ts）`);process.exit(127)";
// IM_FN_SH／IM_FN_PS — 兩種 shell 的標準定義（同 setup.md「啟動」）；PS 7.3 前會剝參數引號，故 PS 版轉 JSON＋base64 傳
export const IM_FN_SH = `claude-im() { bun -e '${IM_JS}' -- "$@"; }`;
export const IM_FN_PS = `function claude-im { bun -e '${IM_JS}' '--' '--mh-b64' ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject @($args) -Compress)))) }`;

// imEntryCheck — 檢查 shell 設定檔中的 claude-im：[狀態, 訊息]；只讀不改
export function imEntryCheck(): [string, string] {
  const sh = [".bashrc", ".zshrc", ".bash_aliases", ".bash_profile", ".zprofile", ".profile"];
  const ps = ["Documents/WindowsPowerShell/Microsoft.PowerShell_profile.ps1", "Documents/PowerShell/Microsoft.PowerShell_profile.ps1"];
  const want = IS_WIN ? IM_FN_PS : IM_FN_SH;
  let found = 0, stale = false;
  const scan = (files: string[], re: RegExp, canon: string) => {
    for (const f of files) {
      let text = "";
      try { text = readFileSync(join(HOME, f), "utf8"); } catch { continue; }
      for (const l of text.split(/\r?\n/)) if (re.test(l)) { found++; if (l.trim() !== canon) stale = true; }
    }
  };
  // 各設定檔裡的每一份都要是新定義；哪一份生效依 shell 而定，不猜
  scan(sh, /^\s*(alias claude-im=|claude-im\s*\(\))/, IM_FN_SH);
  if (IS_WIN) scan(ps, /^\s*function\s+claude-im\b/i, IM_FN_PS);
  if (!found) return ["WARN", `shell 設定檔缺 claude-im，加入這一行：${want}`];
  if (stale) return ["WARN", `claude-im 不是統一啟動器的定義，刪掉舊行（含 alias）再加入這一行，同名 alias 與函式並存會讓設定檔語法錯誤：${want}`];
  return ["PASS", "claude-im 為統一啟動器"];
}

// ── 建置檢查共用 ──

// report — 檢查結果暫存：say 記一行 `<狀態> <步驟> <訊息>`；finish 依步驟編號穩定排序輸出，有 FAIL 以 1 結束
export function report() {
  const rows: { n: number; i: number; line: string }[] = [];
  let fail = false;
  return {
    say(st: string, step: string, msg: string) {
      rows.push({ n: parseFloat(step) || 0, i: rows.length, line: `${st.padEnd(4)} ${step} ${msg}` });
      if (st === "FAIL") fail = true;
    },
    finish(): never {
      rows.sort((a, b) => Math.trunc(a.n) - Math.trunc(b.n) || a.i - b.i);
      for (const r of rows) console.log(r.line);
      process.exit(fail ? 1 : 0);
    },
  };
}

// envVal — 比照 server 取值：環境變數優先，其次 .env 第一筆（值原樣不去引號）；都沒有為空字串
export function envVal(envFile: string, key: string): string {
  if (process.env[key] !== undefined) return process.env[key]!;
  try {
    for (const l of readFileSync(envFile, "utf8").split(/\r?\n/)) if (l.startsWith(`${key}=`)) return l.slice(key.length + 1);
  } catch {}
  return "";
}

// permOf — 檔案權限的八進位字串（如 600）；Windows 不比對權限，回 null
export function permOf(f: string): string | null {
  if (IS_WIN) return null;
  try { return (statSync(f).mode & 0o777).toString(8); } catch { return null; }
}

// WIN_PERM_SKIP — Windows 上權限項的固定說明：檔案放在使用者設定檔目錄下即可，不另放寬
export const WIN_PERM_SKIP = "略過（Windows 依使用者設定檔預設 ACL）";

// registryFiles — 祕書目錄 data/ 下兩層內的登錄檔（internal*、external* 開頭的 .md，含同名子目錄內的檔）
export function registryFiles(secDir: string): string[] {
  const data = join(secDir, "data"), out: string[] = [];
  const walk = (dir: string, depth: number, under: boolean) => {
    let ents: import("node:fs").Dirent[] = [];
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const hit = under || /^(internal|external)/.test(e.name);
      if (e.isDirectory() && depth < 2) walk(join(dir, e.name), depth + 1, hit);
      else if (e.isFile() && hit && e.name.endsWith(".md")) out.push(join(dir, e.name));
    }
  };
  walk(data, 1, false);
  return out.sort();
}

// placeholderLines — 登錄檔中殘留模版佔位 <…> 的行數；引言行（> 開頭）是模版說明，不計
export function placeholderLines(files: string[], re = /<[^<>]+>/): number {
  let n = 0;
  for (const f of files) {
    try { for (const l of readFileSync(f, "utf8").split(/\r?\n/)) if (!l.startsWith(">") && re.test(l)) n++; } catch {}
  }
  return n;
}

// inGitRepo — 目錄是否在 git 工作樹內；缺 git 時為 null
export function inGitRepo(dir: string): boolean | null {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"], { stdio: "ignore", windowsHide: true });
  if (r.error) return null;
  return r.status === 0;
}

// readJson — 讀 JSON 檔：不存在為 undefined，無法解析為 null
export function readJson(f: string): any {
  let text: string;
  try { text = readFileSync(f, "utf8"); } catch { return undefined; }
  try { return JSON.parse(text); } catch { return null; }
}
