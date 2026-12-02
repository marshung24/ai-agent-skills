// Telegram 串接建置檢查（僅 Claude Code 端）：唯讀偵測本機狀態，供 AI 在建置／排查開始時決定從哪一步接手
//
// 使用情境：見 setup.md〈流程總覽〉「檢查腳本」；FAIL 只擋所屬與相依步驟，其餘未受阻的步驟照做
// 輸出：stdout 每項一行 `<狀態> <步驟> <訊息>`，依步驟編號排序；步驟編號對應〈流程總覽〉
//   PASS 該項觀測成立／FAIL 收發不通、安全失守或資料外洩／WARN 非必要問題，不擋／INFO 現況說明／ASK 本機偵測不到，須問使用者
// 結束碼：有任一 FAIL 為 1，否則 0（不代表流程完成）；參數錯誤為 2
// 安全：不輸出 token、使用者或群組 ID；唯一連外動作是以 token 呼叫 getMe（只送往 api.telegram.org）
// 不寫入任何檔案；Windows 上權限項只說明不判定，執行中 server 的歸屬不判定
//
// 用法：bun check-setup.ts [--offline | -h]
//   --offline   跳過 getMe，token 有效性不驗證
//   -h, --help  顯示本說明
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  envVal, HOME, imEntryCheck, inGitRepo, installed, isClaudeCli, IS_WIN, listProcs, permOf, placeholderLines, procCwd,
  readJson, realDir, registryFiles, report, usageOf, versionCompare, WIN_PERM_SKIP,
  SECRETARY_DIR,
} from "./im-lib.ts";
import { digestStatus } from "./digest-watch.ts";

let offline = false;
const a = process.argv[2];
if (a === "--offline") offline = true;
else if (a === "-h" || a === "--help") { console.log(usageOf(import.meta.path)); process.exit(0); }
else if (a !== undefined) { console.error(`未知參數：${a}`); console.error(usageOf(import.meta.path)); process.exit(2); }

// 路徑皆為官方 telegram plugin 的固定位置；強化版沿用同一份設定與 cache 目錄
const CH_DIR = join(HOME, ".claude", "channels", "telegram");
const ENV = join(CH_DIR, ".env");
const PLUGIN_KEY = "telegram@claude-plugins-official";
const SEC_DIR = SECRETARY_DIR;
const CACHE_DIR = join(HOME, ".claude", "plugins", "cache", "claude-plugins-official", "telegram");
const API = process.env.MH_TG_API_BASE || "https://api.telegram.org";
const { say, finish } = report();
const tsOf = (name: string) => join(import.meta.dir, name);

// 步驟 5 前置工具：bun 跑 server（本檢查即由 bun 執行）、git 裝強化版
if (Bun.which("bun")) say("PASS", "5.橋接層", "bun 在 PATH");
else say("FAIL", "5.橋接層", "bun 不在 PATH：claude-im 與 plugin server 都靠 PATH 找 bun，加入 PATH 後重開終端機");
if (spawnSync("git", ["--version"], { stdio: "ignore", windowsHide: true }).error) say("WARN", "5.橋接層", "git 不在 PATH");
else say("PASS", "5.橋接層", "git 在 PATH");

// 步驟 2、3、6 帳號、bot 與 token：帳號本身偵測不到，以 token 能否通過 getMe 反推；無 token 才 ASK 帳號
const token = envVal(ENV, "TELEGRAM_BOT_TOKEN");
if (!token) {
  say("FAIL", "6.token", `${ENV} 無 TELEGRAM_BOT_TOKEN`);
  say("ASK", "2.帳號", "問使用者是否已有 Telegram 帳號、是否已建 bot");
} else {
  if (IS_WIN) say("INFO", "6.token", `.env 權限${WIN_PERM_SKIP}`);
  else {
    const perm = permOf(ENV);
    if (perm === "600") say("PASS", "6.token", ".env 權限 600");
    else say("FAIL", "6.token", `.env 權限 ${perm}，應為 600`);
  }
  if (offline) {
    say("INFO", "6.token", "--offline：未驗證 token");
  } else {
    let me: any = null, raw = "";
    try {
      const r = await fetch(`${API}/bot${token}/getMe`, { signal: AbortSignal.timeout(10_000) });
      raw = await r.text();
      me = JSON.parse(raw);
    } catch (e: any) { raw ||= String(e?.message ?? e); }
    if (me?.ok === true) {
      say("PASS", "2.帳號", "token 有效，帳號與 bot 已存在");
      say("PASS", "3.bot", `@${me.result?.username} id=${me.result?.id}`);
      // can_read_all_group_messages＝true 即隱私模式已關；BotFather 改設定後須重新進群才反映
      if (me.result?.can_read_all_group_messages === true) say("INFO", "3.bot", "隱私模式已關（收得到未 @ 的群組訊息）");
      else say("WARN", "3.bot", "隱私模式開啟（只收 @ 與回覆）；要收錄上下文需 /setprivacy Disable 後重新進群");
      // can_join_groups＝false 即 /setjoingroups 已關，他人無法拉此 bot 進群
      if (me.result?.can_join_groups === true) say("INFO", "3.bot", "允許加入群組");
      else say("WARN", "3.bot", "不允許加入群組；要進群需 /setjoingroups Enable");
    // 401 才確定是 token 問題；其他失敗（逾時、DNS）不判 FAIL
    } else if (me?.error_code === 401) {
      say("FAIL", "6.token", "token 無效或已 /revoke");
    } else {
      // 錯誤訊息可能含請求網址，先遮掉 token
      say("WARN", "6.token", `getMe 失敗（網路？）：${(me?.description ?? raw.slice(0, 120)).split(token).join("***")}`);
    }
  }
}

// 步驟 2 瀏覽器工具：只讀設定檔，不連線；Claude in Chrome 由 AI 看 session 工具判定
const cj = readJson(join(HOME, ".claude.json"));
const mcpKeys = [...Object.keys(cj?.mcpServers ?? {}), ...Object.keys(cj?.projects?.[process.cwd()]?.mcpServers ?? {})];
const gs = readJson(join(HOME, ".claude", "settings.json"));
if (mcpKeys.some(k => /playwright/.test(k)) || Object.entries(gs?.enabledPlugins ?? {}).some(([k, v]) => v === true && /playwright/.test(k))) {
  say("PASS", "2.帳號", "Playwright MCP 已設定");
} else {
  say("WARN", "2.帳號", "未設定 Playwright MCP；session 也無 Claude in Chrome 時，併入整體授權補裝");
}

// 步驟 5 Mini App：非 off 即為預設開啟
if (envVal(ENV, "TELEGRAM_MINIAPP") === "off") say("PASS", "5.橋接層", "Mini App 已關");
else say("WARN", "5.橋接層", `Mini App 未關：AI 直接在 ${ENV} 設 TELEGRAM_MINIAPP=off`);

// 步驟 5 橋接層：官方 plugin 已安裝、強化版已覆蓋最新版本目錄、未全域啟用
if (installed()?.[PLUGIN_KEY]) {
  say("PASS", "5.橋接層", `${PLUGIN_KEY} 已安裝`);
  // 執行的是 cache 內版本號最大的目錄；強化版安裝時會把原檔備份成 server.ts.official，以此判定已套用
  let vers: string[] = [];
  try { vers = readdirSync(CACHE_DIR).sort(versionCompare); } catch {}
  const ver = vers.at(-1);
  const srv = ver ? join(CACHE_DIR, ver, "server.ts") : "";
  if (ver && existsSync(`${srv}.official`)) {
    say("PASS", "5.橋接層", `強化版已套用（${ver}）`);
    // 歷史保存上限：強化版寫死於 prune()，plugin 更新或重裝會蓋回原值，數值與目標不符時提示改法
    const tune = tsOf("tune-history.ts");
    const t = spawnSync(process.execPath, [tune, "--check", "--file", srv], { encoding: "utf8" });
    const tuneOut = `${t.stdout ?? ""}${t.stderr ?? ""}`;
    if (t.status === 0) say("PASS", "9.選用", "歷史保存上限符合目標（5000 則／140 天；超過 500MB 縮到 2000 則）");
    else if (t.status === 1) {
      const cur = tuneOut.split("\n").filter(l => l.includes("目前=")).map(l => l.split(/\s+/).slice(0, 2).join("")).join(" ");
      say("WARN", "9.選用", `歷史保存上限不符（${cur}）：跑 bun ${tune} --apply 後重開接 Telegram 的 session`);
    } else say("WARN", "9.選用", `無法判讀歷史保存上限：${tuneOut.trim().split("\n").at(-1)}`);
    // stdin 補丁：強化版不處理 stdin EOF，session 結束或 /mcp 重連會留下佔鎖的孤兒 server，下個 session 收不到訊息
    const fix = tsOf("patch-stdin-exit.ts");
    const rc = spawnSync(process.execPath, [fix, "--check", "--file", srv], { stdio: "ignore" }).status;
    if (rc === 0) say("PASS", "5.橋接層", "stdin 補丁在位（結束時不留孤兒 server）");
    else if (rc === 1) say("WARN", "5.橋接層", `stdin 補丁未套用，session 結束或 /mcp 重連會留下孤兒 server：跑 bun ${fix} --apply 後重開接 Telegram 的 session`);
    else say("WARN", "5.橋接層", "無法判讀 stdin 補丁（錨點不符，可能是強化版改版）");
  } else {
    say("FAIL", "5.橋接層", `強化版未套用於最新版本 ${ver ?? "?"}（plugin 更新後須重跑強化版安裝）`);
  }
} else {
  say("FAIL", "5.橋接層", `${PLUGIN_KEY} 未安裝`);
}
// 應只在接 Telegram 的 session 以祕書目錄設定啟用；全域啟用會讓每個 session 起 server
if (gs === null) say("WARN", "5.橋接層", "全域 settings.json 無法解析，是否全域啟用未檢查");
else if (gs?.enabledPlugins?.[PLUGIN_KEY] === true) say("FAIL", "5.橋接層", "全域 settings.json 啟用了 telegram plugin，每個 session 都會搶 poller");
else say("PASS", "5.橋接層", "未全域啟用");

// 步驟 7 存取設定：access.json 的私訊政策、限速、admins、觸發字；只輸出人數，不輸出 ID
const ACC = join(CH_DIR, "access.json");
const acc = readJson(ACC);
// limitOn：判準同 server，取整後大於 0 才算限速
const LIM_KEYS = ["messagesPerMinute", "messagesPerHour", "tokensPerDay"];
const num = (v: unknown) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? n : 0; };
if (acc === null) {
  say("FAIL", "7.存取設定", "access.json 無法解析，server 會改用 pairing 預設");
} else if (acc !== undefined) {
  // 未設 dmPolicy 時 server 預設為 pairing
  const pol = acc.dmPolicy ?? "pairing";
  if (pol === "allowlist") say("PASS", "7.存取設定", "dmPolicy=allowlist");
  else say("FAIL", "7.存取設定", `dmPolicy=${pol}，應為 allowlist`);
  say("INFO", "7.存取設定", `allowFrom ${(acc.allowFrom ?? []).length} 人、群組 ${Object.keys(acc.groups ?? {}).length} 個`);
  if (pol === "allowlist" && (acc.allowFrom ?? []).length === 0) say("FAIL", "7.存取設定", "allowFrom 為空，沒有人能私訊");
  // 數值高低由負責人自訂，不檢查
  if (!acc.limits || typeof acc.limits !== "object" || Array.isArray(acc.limits)) {
    say("WARN", "7.存取設定", "未設 limits（防 AI 間迴圈；用群組時建議設）");
  } else if (LIM_KEYS.some(k => num(acc.limits[k]) > 0)) {
    say("PASS", "7.存取設定", `已設 limits（${Object.entries(acc.limits).map(([k, v]) => `${k}=${v}`).join(" ")}）`);
  } else {
    say("WARN", "7.存取設定", "limits 值無效，等同不限（至少一欄須大於 0）");
  }
  // userLimits 明設 0 或負數會覆寫成不限，可能是刻意，交人判斷
  const ul = Object.values(acc.userLimits ?? {}).filter((v: any) =>
    v && typeof v === "object" && !Array.isArray(v) && Object.entries(v).some(([k, x]) => LIM_KEYS.includes(k) && num(x) <= 0)).length;
  if (ul > 0) say("WARN", "7.存取設定", `userLimits 有 ${ul} 個不限額度的對象（須確認不是其他 bot）`);
  // admins 不受 limits 限制；是否只有負責人須人工比對，故只報人數
  if (Array.isArray(acc.admins) && acc.admins.length > 0) say("INFO", "7.存取設定", `admins ${acc.admins.length} 人：須只有負責人`);
  else say("WARN", "7.存取設定", "未設 admins");
  // 觸發字 @all 為群組廣播契約（collaboration.md〈訊息契約〉）；以樣式實際比對 "@all"，不比字面
  if ((Array.isArray(acc.mentionPatterns) ? acc.mentionPatterns : []).some((p: string) => { try { return new RegExp(p).test("@all"); } catch { return false; } })) {
    say("PASS", "7.存取設定", "mentionPatterns 可觸發 @all");
  } else {
    say("WARN", "7.存取設定", "mentionPatterns 無 @all 觸發字（設法見 setup.md〈群組與授權〉）");
  }
  // requireMention 未設時 server 預設為 true；設 false 的群組每則訊息都進 session
  const free = (Object.values(acc.groups ?? {}) as any[]).filter(g => g?.requireMention === false).length;
  if (free > 0) say("WARN", "7.存取設定", `${free} 個群組 requireMention=false，未 @ 的訊息也會觸發`);
  else say("PASS", "7.存取設定", "群組皆需 @ 才觸發");
} else {
  say("FAIL", "7.存取設定", `${ACC} 不存在（尚未寫入）`);
}

// regMissing：列出 internal.md 未填的必要欄位（bot username、負責人 user ID／username）
// 解析模版的表格形狀：〈祕書〉為「欄位｜值」、〈負責人〉為「user ID｜username｜暱稱」；值不是帳號格式即未填，每位負責人都要有 username
function regMissing(text: string): string {
  let sec = "", bot = false, owner = false, noU = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("## ")) { sec = line; continue; }
    const c = line.split("|");
    if (c.length < 3) continue;
    if (sec.startsWith("## 祕書") && c[1].trim() === "bot username" && /^@?[A-Za-z0-9_]+/.test(c[2].trim())) bot = true;
    if (sec.startsWith("## 負責人") && /^ *[0-9]+ *$/.test(c[1])) {
      owner = true;
      if (!/^@[A-Za-z0-9_]+$/.test((c[2] ?? "").replace(/ /g, ""))) noU = true;
    }
  }
  const o: string[] = [];
  if (!bot) o.push("bot username");
  if (!owner) o.push("負責人 user ID"); else if (noU) o.push("負責人 username");
  return o.join(" ");
}

// 步驟 4、8 祕書目錄與登錄檔：存在、非 git repo、只在此啟用 plugin、AGENTS.md 宣告資料目錄、登錄檔已建
const secOk = existsSync(SEC_DIR) && statSync(SEC_DIR).isDirectory();
if (secOk) {
  // 缺 git 時無從判定，不可當成不在 repo 內
  const repo = inGitRepo(SEC_DIR);
  if (repo === null) say("WARN", "4.環境設定", `祕書目錄 ${SEC_DIR} 存在；缺 git，是否在 repo 內未檢查`);
  else if (repo) say("FAIL", "4.環境設定", `祕書目錄 ${SEC_DIR} 在 git repo 內，資料含 ID 與個資，須改用非 repo 目錄`);
  else say("PASS", "4.環境設定", `祕書目錄 ${SEC_DIR}`);
  if (readJson(join(SEC_DIR, ".claude", "settings.json"))?.enabledPlugins?.[PLUGIN_KEY] === true) {
    say("PASS", "5.橋接層", "祕書目錄 .claude/settings.json 已啟用 telegram plugin");
  } else {
    say("FAIL", "5.橋接層", "祕書目錄 .claude/settings.json 未啟用 telegram plugin（見 setup.md〈祕書目錄〉）");
  }
  let agents = "";
  try { agents = readFileSync(join(SEC_DIR, "AGENTS.md"), "utf8"); } catch {}
  if (/^## Telegram AI 團隊/m.test(agents)) say("PASS", "4.環境設定", "AGENTS.md 有〈Telegram AI 團隊〉");
  else say("WARN", "4.環境設定", "AGENTS.md 缺〈Telegram AI 團隊〉段（載入規則見 setup.md〈祕書目錄〉）");
  const reg = join(SEC_DIR, "data", "internal.md");
  if (existsSync(reg)) {
    say("PASS", "8.登錄檔", "internal.md 已建");
    // 內容：自介與同意的必要欄位已填、無模版佔位；只報欄位名與數量，不輸出值
    const miss = regMissing(readFileSync(reg, "utf8"));
    if (miss) say("WARN", "8.登錄檔", `internal.md 未填：${miss}（自介會被擋；依 collaboration-flows.md〈認識與更新〉）`);
    else say("PASS", "8.登錄檔", "internal.md 必要欄位已填");
    let subs: string[] = [];
    try { subs = readdirSync(join(SEC_DIR, "data", "internal")).filter(f => f.endsWith(".md")).sort().map(f => join(SEC_DIR, "data", "internal", f)); } catch {}
    const n1 = placeholderLines([reg, ...subs]);
    if (n1 > 0) say("WARN", "8.登錄檔", `internal 登錄殘留 ${n1} 行模版佔位 <…>`);
    const n2 = placeholderLines([reg, ...subs], /待確認/);
    if (n2 > 0) say("WARN", "8.登錄檔", `internal 登錄有 ${n2} 行「待確認」（含其他平台欄位），須負責人定版`);
  } else {
    say("WARN", "8.登錄檔", "缺 data/internal.md（建檔見 internal-setup.md）");
  }
  // 權限：登錄檔含 ID 與個資，主檔與子檔皆應 600
  if (IS_WIN) say("INFO", "8.登錄檔", `登錄檔權限${WIN_PERM_SKIP}`);
  else {
    const bad = registryFiles(SEC_DIR).filter(f => permOf(f) !== "600").map(f => relative(join(SEC_DIR, "data"), f));
    if (bad.length) say("WARN", "8.登錄檔", `登錄檔權限非 600：${bad.join(" ")}`);
    else say("PASS", "8.登錄檔", "登錄檔權限皆 600");
  }
} else {
  say("FAIL", "4.環境設定", `祕書目錄 ${SEC_DIR} 不存在（MH_IM_SECRETARY_DIR 可改；見 setup.md〈祕書目錄〉）`);
}

// 步驟 4.3 啟動入口：shell 設定檔中的 claude-im 須為統一啟動器的定義；只檢查、不改寫
const [entrySt, entryMsg] = imEntryCheck();
say(entrySt, "4.啟動入口", entryMsg);

// 步驟 11 執行期：poller 唯一、一般 shell 無 token 變數、無 MCP 失敗快取
// 只允許單一接收 session（帶 --channels 且含 plugin:telegram 的 claude，平台順序不拘）底下的 server；其餘皆為殘留
const procs = listProcs();
if (!procs) {
  say("WARN", "11.驗證", "取不到程序清單，接收 session 與 server 未檢查");
} else {
  const byPid = new Map(procs.map(p => [p.pid, p]));
  const hosts = procs.filter(p => isClaudeCli(p.cmd) && / --channels /.test(` ${p.cmd} `) && p.cmd.includes("plugin:telegram@")).map(p => p.pid);
  // owned：沿父程序往上找，祖先含任一接收 session 即屬於它
  const owned = (pid: number) => {
    for (let p = byPid.get(pid); p && p.pid > 1; p = byPid.get(p.ppid)) if (hosts.includes(p.pid)) return true;
    return false;
  };
  // 只算 telegram plugin 的 server：工作目錄須在 plugin cache 下，免誤認他案的 bun server.ts；Windows 取不到工作目錄
  const rCache = realDir(CACHE_DIR);
  const servers = IS_WIN ? [] : procs.filter(p => /bun.*server\.ts/.test(p.cmd) && (procCwd(p.pid) ?? "").startsWith(rCache + "/")).map(p => p.pid);
  const kept = servers.filter(owned), strays = servers.filter(s => !owned(s));
  if (hosts.length === 0) say("INFO", "11.驗證", "無帶 Telegram 的接收 session（未以 claude-im 啟動，或祕書目錄未啟用 telegram plugin）");
  else if (hosts.length === 1) {
    if (IS_WIN) say("PASS", "11.驗證", `接收 session ${hosts[0]}`);
    else if (kept.length) say("PASS", "11.驗證", `接收 session ${hosts[0]}，其下 server ${kept.length} 個`);
    else say("FAIL", "11.驗證", `接收 session ${hosts[0]} 其下無 server，收不到訊息：/mcp 重連或重開`);
    const hc = procCwd(hosts[0]);
    if (hc !== null && hc !== realDir(SEC_DIR)) say("WARN", "11.驗證", `接收 session 不在祕書目錄啟動（目前：${hc}）`);
  } else {
    say("FAIL", "11.驗證", `${hosts.length} 個 session 帶 --channels（${hosts.join(" ")}），只能留一個`);
  }
  if (IS_WIN) {
    say("INFO", "11.驗證", "Windows 未判定殘留 server；收不到訊息時在工作管理員結束不屬接收 session 的 bun");
  } else if (strays.length) {
    let lockPid = "";
    try { lockPid = readFileSync(join(CH_DIR, "data", "telegram.lock"), "utf8").trim(); } catch {}
    const hint = strays.map(String).includes(lockPid) ? `；其中 ${lockPid} 持有 telegram.lock，清除後於接收 session 執行 /mcp 重連` : "";
    say("FAIL", "11.驗證", `殘留 server ${strays.length} 個（不屬接收 session）：kill ${strays.join(" ")}${hint}`);
  } else {
    say("PASS", "11.驗證", "無殘留 server");
  }
}
// token 應只在 .env；export 到 shell 會被所有子行程繼承
const tgEnv = Object.keys(process.env).filter(k => k.startsWith("TELEGRAM_"));
if (tgEnv.length) say("FAIL", "11.驗證", `目前 shell 有 TELEGRAM_ 環境變數：${tgEnv.join("、")}（請使用者自行移除）`);
else say("PASS", "11.驗證", "shell 無 TELEGRAM_ 環境變數");
// 曾連線失敗的 MCP server 會被快取，15 分鐘內同名 server 略過不啟動
if (Object.keys(readJson(join(HOME, ".claude", "mcp-needs-auth-cache.json")) ?? {}).some(k => /telegram/.test(k))) {
  say("WARN", "11.驗證", "MCP 失敗快取有 telegram 項，15 分鐘內會被略過");
}

// 步驟 4.5 定時彙報（選用）：設定是否合法、啟用哪些用途、有無已停止者
for (const [st, msg] of digestStatus()) say(st, "4.定時彙報", msg);
// 步驟 14 拒寫設定（setup.md〈拒寫設定〉）：建議項，未設只 INFO；只認 Edit／Write 類規則含檔名，Bash 寫入無法靜態判定
if (secOk) {
  const deny = [join(SEC_DIR, ".claude", "settings.json"), join(SEC_DIR, ".claude", "settings.local.json"), join(HOME, ".claude", "settings.json")]
    .flatMap(f => { const j = readJson(f); return Array.isArray(j?.permissions?.deny) ? j.permissions.deny : []; })
    .filter((r: unknown) => typeof r === "string" && /^(Edit|Write|MultiEdit|NotebookEdit)\(/.test(r)).join("\n");
  const miss = ["AGENTS.md", "CLAUDE.md", "internal.md", "access.json"].filter(f => !deny.includes(f));
  if (miss.length) say("INFO", "14.拒寫設定", `建議（非必要）：permissions.deny 的 Edit／Write 未涵蓋 ${miss.join(" ")}，安裝最後再設，見 setup.md〈拒寫設定〉`);
  else say("PASS", "14.拒寫設定", "permissions.deny 有 4 個主要檔名的 Edit／Write 規則（路徑、其餘檔案與 Bash 寫入未驗證）");
}

finish();
