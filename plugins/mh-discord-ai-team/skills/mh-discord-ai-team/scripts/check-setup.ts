// Discord 串接建置檢查：唯讀偵測本機狀態，供 AI 在建置／排查開始時決定從哪一步接手
//
// 使用情境：見 setup.md〈流程總覽〉「檢查腳本」；FAIL 只擋所屬與相依步驟，其餘未受阻的步驟照做
// 輸出：stdout 每項一行 `<狀態> <步驟> <訊息>`，依步驟編號排序；步驟編號對應〈流程總覽〉
//   PASS 該項觀測成立／FAIL 收發不通、安全失守或資料外洩／WARN 非必要問題，不擋／INFO 現況說明／ASK 本機偵測不到，須問使用者
// 結束碼：有任一 FAIL 為 1，否則 0（不代表流程完成）；參數錯誤為 2
// 安全：不輸出 token、使用者或頻道 ID；唯一連外動作是以 token 查自身使用者與自身應用（只送往 discord.com，token 只放標頭）
// 不寫入任何檔案；Windows 上權限項只說明不判定，執行中 server 的版本不比對
//
// 用法：bun check-setup.ts [--offline | -h]
//   --offline   不連外，token 與 intent 不驗證
//   -h, --help  顯示本說明
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  envVal, HOME, imEntryCheck, inGitRepo, installPaths, INSTALLED, isClaudeCli, IS_WIN, listProcs, permOf, placeholderLines,
  procAgeSec, procCwd, readJson, realDir, registryFiles, report, usageOf, WIN_PERM_SKIP,
  SECRETARY_DIR,
} from "./im-lib.ts";
import { digestStatus } from "./digest-watch.ts";

let offline = false;
const a = process.argv[2];
if (a === "--offline") offline = true;
else if (a === "-h" || a === "--help") { console.log(usageOf(import.meta.path)); process.exit(0); }
else if (a !== undefined) { console.error(`未知參數：${a}`); console.error(usageOf(import.meta.path)); process.exit(2); }

// 路徑皆為官方 discord plugin 的固定位置
const CH_DIR = join(HOME, ".claude", "channels", "discord");
const ENV = join(CH_DIR, ".env");
const PLUGIN_KEY = "discord@claude-plugins-official";
const CACHE_DIR = join(HOME, ".claude", "plugins", "cache", "claude-plugins-official", "discord");
const SEC_DIR = SECRETARY_DIR;
const API = process.env.MH_DC_API_BASE || "https://discord.com/api/v10";
const { say, finish } = report();

// 步驟 5 前置工具：bun 跑 server（本檢查即由 bun 執行）
if (Bun.which("bun")) say("PASS", "5.橋接層", "bun 在 PATH");
else say("FAIL", "5.橋接層", "bun 不在 PATH：claude-im 與 plugin server 都靠 PATH 找 bun，加入 PATH 後重開終端機");

// 步驟 2、3、6 帳號、bot 與 token
// api：回 [HTTP 狀態碼（無回應為 0）, 回應 JSON]；token 只放請求標頭
async function api(path: string, token: string): Promise<[number, any]> {
  try {
    const r = await fetch(`${API}/${path}`, {
      headers: { Authorization: `Bot ${token}`, "User-Agent": "DiscordBot (local-check, 1)" },
      signal: AbortSignal.timeout(10_000),
    });
    let body: any = null;
    try { body = await r.json(); } catch {}
    return [r.status, body];
  } catch { return [0, null]; }
}
const token = envVal(ENV, "DISCORD_BOT_TOKEN");
if (!token) {
  say("FAIL", "6.token", `${ENV} 無 DISCORD_BOT_TOKEN`);
  say("ASK", "2.帳號", "問使用者是否已有 Discord 帳號、可邀請 bot 的伺服器與 bot");
} else {
  if (existsSync(ENV)) {
    const p = permOf(ENV);
    if (IS_WIN) say("INFO", "6.token", `.env 權限${WIN_PERM_SKIP}`);
    else if (p === "600") say("PASS", "6.token", ".env 權限 600");
    else say("FAIL", "6.token", `.env 權限 ${p}，應為 600`);
  }
  if (offline) {
    say("INFO", "6.token", "--offline：未驗證 token 與 intent");
  } else {
    const [code] = await api("users/@me", token);
    if (code === 200) {
      say("PASS", "2.帳號", "token 有效，帳號與 bot 已存在");
      const [ac, app] = await api("applications/@me", token);
      // flags 的 bit 18／19 即 Message Content Intent（已核准／未驗證 bot 可用）
      if (ac === 200 && app && typeof app === "object") {
        const flags = Number(app.flags ?? 0);
        if (((flags >> 18) | (flags >> 19)) & 1) say("PASS", "3.bot", "Message Content Intent 已開");
        else say("FAIL", "3.bot", "Message Content Intent 未開，收到的訊息沒有內容");
        if (app.bot_public === true) say("INFO", "3.bot", "Public Bot 開啟（他人可邀請此 bot）");
        else say("PASS", "3.bot", "Public Bot 已關");
      } else {
        say("WARN", "3.bot", "查不到應用設定，intent 未檢查");
      }
    } else if (code === 401) {
      say("FAIL", "6.token", "token 無效或已重設");
    } else {
      say("WARN", "6.token", `查詢失敗（HTTP ${code || "無回應"}），token 未驗證`);
    }
  }
}

// 步驟 5 橋接層：plugin 已安裝、補丁在位、未全域啟用
const paths = existsSync(INSTALLED) ? installPaths(PLUGIN_KEY) : [];
const patcher = join(import.meta.dir, "patch-bridge.ts");
if (paths.length) {
  say("PASS", "5.橋接層", `${PLUGIN_KEY} 已安裝`);
  const rc = spawnSync(process.execPath, [patcher, "--check"], { stdio: "ignore" }).status;
  if (rc === 0) say("PASS", "5.橋接層", "橋接補丁在位");
  else if (rc === 1) say("FAIL", "5.橋接層", `橋接補丁不在位：跑 bun ${patcher} --apply 後重開接收 session`);
  else if (rc === 127) say("FAIL", "5.橋接層", `已登記安裝但找不到 plugin 檔案（快取被清？）：重裝 ${PLUGIN_KEY}`);
  else say("FAIL", "5.橋接層", "橋接補丁與目前 plugin 版本不相容：更新本 skill；之前 Discord 停用");
} else {
  say("FAIL", "5.橋接層", `${PLUGIN_KEY} 未安裝`);
}
const gs = readJson(join(HOME, ".claude", "settings.json"));
if (gs === null) say("WARN", "5.橋接層", "全域 settings.json 無法解析，是否全域啟用未檢查");
else if (gs?.enabledPlugins?.[PLUGIN_KEY] === true) say("FAIL", "5.橋接層", "全域 settings.json 啟用了 discord plugin，每個 session 都會連線");
else say("PASS", "5.橋接層", "未全域啟用");

// 步驟 7 存取設定：只輸出人數與數量，不輸出 ID
const ACC = join(CH_DIR, "access.json");
const acc = readJson(ACC);
if (acc === undefined) {
  say("FAIL", "7.存取設定", `${ACC} 不存在（尚未寫入）`);
} else if (!acc || typeof acc !== "object" || Array.isArray(acc)) {
  say("FAIL", "7.存取設定", "access.json 無法解析，server 會改用 pairing 預設");
} else {
  const pol = acc.dmPolicy ?? "pairing", n = (acc.allowFrom ?? []).length;
  if (pol === "allowlist") say("PASS", "7.存取設定", "dmPolicy=allowlist");
  else say("FAIL", "7.存取設定", `dmPolicy=${pol}，應為 allowlist`);
  if (n === 0) say("FAIL", "7.存取設定", "allowFrom 為空，沒有人能私訊或核准");
  else if (n === 1) say("PASS", "7.存取設定", "allowFrom 1 人");
  else say("WARN", "7.存取設定", `allowFrom ${n} 人：名單內都能核准工具，須皆為負責人`);
  // 觸發字以樣式實際比對 "@all"，不比字面
  const trig = (Array.isArray(acc.mentionPatterns) ? acc.mentionPatterns : []).some((p: string) => { try { return new RegExp(p, "i").test("@all"); } catch { return false; } });
  if (trig) say("PASS", "7.存取設定", "mentionPatterns 可觸發 @all");
  else say("WARN", "7.存取設定", "mentionPatterns 無 @all 觸發字");
  const groups = Object.values(acc.groups ?? {}) as any[];
  const free = groups.filter(g => g?.requireMention === false).length;
  if (free > 0) say("WARN", "7.存取設定", `${free} 個頻道 requireMention=false，未 @ 的訊息也會觸發`);
  else say("PASS", "7.存取設定", "頻道皆需 @ 才觸發");
  say("INFO", "11.頻道", `已授權頻道 ${groups.length} 個`);
}

// regMissing：列出 internal.md 未填的 Discord 必要欄位；〈負責人〉依表頭名稱定位欄位
function regMissing(text: string): string {
  let sec = "", cId = 0, cUn = 0, bn = false, bi = false, owner = false, noU = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("## ")) { sec = line; cId = 0; cUn = 0; continue; }
    const c = line.split("|").map(x => x.trim());
    if (c.length < 3) continue;
    if (sec.startsWith("## 祕書")) {
      if (c[1] === "Discord bot username" && /^@?[A-Za-z0-9_.-]+$/.test(c[2])) bn = true;
      if (c[1] === "Discord bot user ID" && /^[0-9]+$/.test(c[2])) bi = true;
    } else if (sec.startsWith("## 負責人")) {
      if (!cId) { cId = c.indexOf("Discord user ID"); cUn = c.indexOf("Discord username"); if (cId < 0) cId = 0; if (cUn < 0) cUn = 0; continue; }
      if (/^[0-9]+$/.test(c[cId] ?? "")) { owner = true; if (!cUn || !/^@?[A-Za-z0-9_.]+$/.test(c[cUn] ?? "")) noU = true; }
    }
  }
  const o: string[] = [];
  if (!bn) o.push("Discord bot username");
  if (!bi) o.push("Discord bot user ID");
  if (!owner) o.push("負責人 Discord user ID"); else if (noU) o.push("負責人 Discord username");
  return o.join("、");
}

// 步驟 4、8 祕書目錄與登錄檔
if (existsSync(SEC_DIR) && statSync(SEC_DIR).isDirectory()) {
  const repo = inGitRepo(SEC_DIR);
  if (repo === null) say("WARN", "4.祕書目錄", "祕書目錄存在；缺 git，是否在 repo 內未檢查");
  else if (repo) say("FAIL", "4.祕書目錄", `祕書目錄 ${SEC_DIR} 在 git repo 內，資料含 ID 與個資，須改用非 repo 目錄`);
  else say("PASS", "4.祕書目錄", `祕書目錄 ${SEC_DIR}`);
  if (readJson(join(SEC_DIR, ".claude", "settings.json"))?.enabledPlugins?.[PLUGIN_KEY] === true) say("PASS", "5.橋接層", "祕書目錄已啟用 discord plugin");
  else say("FAIL", "5.橋接層", "祕書目錄 .claude/settings.json 未啟用 discord plugin");
  let agents = "";
  try { agents = readFileSync(join(SEC_DIR, "AGENTS.md"), "utf8"); } catch {}
  if (/^## Discord AI 團隊/m.test(agents)) say("PASS", "4.祕書目錄", "AGENTS.md 有〈Discord AI 團隊〉");
  else say("WARN", "4.祕書目錄", "AGENTS.md 缺〈Discord AI 團隊〉段，Discord 一律只收件");
  const reg = join(SEC_DIR, "data", "internal.md");
  const regs = registryFiles(SEC_DIR);
  if (existsSync(reg)) {
    const miss = regMissing(readFileSync(reg, "utf8"));
    if (miss) say("WARN", "8.登錄檔", `internal.md 未填：${miss}`);
    else say("PASS", "8.登錄檔", "internal.md 的 Discord 必要欄位已填");
    const n = placeholderLines(regs);
    if (n > 0) say("WARN", "8.登錄檔", `登錄檔殘留 ${n} 行模版佔位 <…>`);
  } else {
    say("WARN", "8.登錄檔", "缺 data/internal.md");
  }
  if (IS_WIN) say("INFO", "8.登錄檔", `登錄檔權限${WIN_PERM_SKIP}`);
  else {
    const bad = regs.filter(f => permOf(f) !== "600").length;
    if (bad > 0) say("WARN", "8.登錄檔", `${bad} 個登錄檔權限非 600`);
    else say("PASS", "8.登錄檔", "登錄檔權限皆 600");
  }
} else {
  say("FAIL", "4.祕書目錄", `祕書目錄 ${SEC_DIR} 不存在（MH_IM_SECRETARY_DIR 可改）`);
}

// 步驟 4.3 啟動入口：shell 設定檔中的 claude-im 須為統一啟動器的定義；只檢查、不改寫
const [entrySt, entryMsg] = imEntryCheck();
say(entrySt, "4.啟動入口", entryMsg);

// 步驟 10 接收 session：以執行檔名 claude 篩選再比對參數
const procs = listProcs();
if (!procs) {
  say("WARN", "10.驗證", "取不到程序清單，接收 session 與執行中的 server 未檢查");
} else {
  const hosts = procs.filter(p => isClaudeCli(p.cmd) && / --channels /.test(` ${p.cmd} `));
  const dcHosts = hosts.filter(p => p.cmd.includes("plugin:discord@")).length;
  const imHosts = hosts.filter(p => p.cmd.includes("plugin:")).length;
  if (dcHosts > 1) say("FAIL", "10.驗證", `${dcHosts} 個 session 接收 Discord，每則都會重複處理，只能留一個`);
  else if (dcHosts === 1) say("PASS", "10.驗證", "接收 session 1 個");
  else if (imHosts > 0) say("FAIL", "10.驗證", "接收 session 未帶 plugin:discord，收不到 Discord：以 claude-im 重開");
  else say("INFO", "10.驗證", "無接收 session 執行");

  // 執行中的 server 是否為目前版本且已載入補丁：比對工作目錄與啟動時間（Windows 取不到工作目錄，不比對）
  const servers = procs.filter(p => /bun.*server\.ts/.test(p.cmd));
  if (IS_WIN) {
    if (servers.length) say("INFO", "10.驗證", "Windows 未比對執行中 server 的版本；plugin 或補丁更新後請以 claude-im 重開");
  } else {
    const rCache = realDir(CACHE_DIR), rPaths = new Set(paths.map(realDir));
    let stale = 0, live = 0;
    for (const p of servers) {
      const d = procCwd(p.pid);
      if (!d || !d.startsWith(rCache + "/")) continue;
      live++;
      if (!rPaths.has(d)) { stale++; continue; }
      const age = procAgeSec(p.pid);
      let mtime = Infinity;
      try { mtime = statSync(join(d, "server.ts")).mtimeMs / 1000; } catch {}
      if (age !== null && Date.now() / 1000 - age < Math.floor(mtime)) stale++;
    }
    if (stale > 0) say("FAIL", "10.驗證", `${stale} 個執行中的 Discord server 不是目前版本或早於補丁：結束 session，以 claude-im 重開`);
    else if (live > 0) say("PASS", "10.驗證", "執行中的 Discord server 為目前版本且晚於補丁");
  }
}
// 步驟 4.5 定時彙報（選用）：設定是否合法、啟用哪些用途、有無已停止者
for (const [st, msg] of digestStatus()) say(st, "4.定時彙報", msg);
// token 應只在 .env；export 到 shell 會被所有子行程繼承
const dcEnv = Object.keys(process.env).filter(k => k.startsWith("DISCORD_"));
if (dcEnv.length) say("FAIL", "10.驗證", `目前 shell 有 DISCORD_ 環境變數：${dcEnv.join("、")}（請使用者自行移除）`);
else say("PASS", "10.驗證", "shell 無 DISCORD_ 環境變數");

finish();
