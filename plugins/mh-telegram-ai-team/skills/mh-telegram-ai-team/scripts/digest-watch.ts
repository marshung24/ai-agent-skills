// 定時彙報 watcher：依排定時刻挑出待通知的請求、待檢核的回答與待重評的合作者，有批次才結束，讓背景指令的結束喚醒 Claude
//
// 使用情境：IM 啟動器（launch.ts）以 --prompt 取得初始 prompt 帶給接收 session；Claude 再以背景指令跑 --watch，
//           結束後依輸出走該平台 skill 的 collaboration-flows.md〈定時彙報〉，處理完再重啟本檔；兩個 *-ai-team skill 各帶一份相同的本檔
// 喚醒原理：Claude 以 Bash run_in_background 跑 --watch；背景指令只在結束時通知 session（過程輸出不通知），閒置 session 收到通知即開新回合。
//           故本檔平時常駐等待，有批次才印 `digest:` 行並結束；Claude 處理完再掛起，循環往復
// 用途：requests（請求彙報）、answers（回答檢核）、trust（回應等級重評）；資料與狀態一律以「用途＋平台」分開，一個平台出問題不擋另一個
// 輸入：祕書目錄（im-lib.ts SECRETARY_DIR）下 configs/digest.env、data/backlog/requests/、data/answers/、data/internal.md
// 輸出：
//   --prompt --platforms a,b  印初始 prompt（含積壓摘要；全未啟用印空）
//   --watch --platforms a,b   放行時寫 data/backlog/.digest-batch.<平台>.json，stdout 印 `digest: kind=… platform=… items=… batch=… log=…`
//   --log <kind> <標頭>       stdin 為內文，追加到該用途的紀錄檔（Claude 記呈報內容用）
//   --reviewed <平台:user ID>…  記下合作者已重評（用途三，Claude 評估後呼叫）
//   --complete <平台> <batchId>  整批處理完成（Claude 呼叫）：刪批次檔、該「用途＋平台」連續停止次數歸零
//   --fail <平台> <batchId> <原因>  本批送失敗（Claude 呼叫）：attempts 加 1、記失敗，watcher 隔 RETRY_MIN 分鐘再交回
//   --defer <平台> <batchId>  發送前已出時段（Claude 呼叫）：解除交出狀態，watcher 到下個時段再交回、不算失敗
//   --resume                  清除所有停止狀態與連續停止次數
//   --configured              設定檔存在則結束碼 0，否則 1（啟動器據以掛 hook）；內容不合法只在 stderr 列出
//   --stop-hook --platforms a,b  Claude Code Stop hook：已啟用而 watcher 不在時，擋下回合結束並要求掛起
// 結束碼：0 有批次待處理或子命令完成／2 共用設定無效或用法錯誤／3 已有 watcher 在跑
//
// 用法：bun digest-watch.ts --prompt|--watch --platforms discord,telegram | --log requests "標頭" < 內文 | --reviewed discord:123 | --complete|--defer discord <batchId> | --fail discord <batchId> <原因> | --resume
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { alive, procStart, SECRETARY_DIR, terminate } from "./im-lib.ts";

export const DATA = join(SECRETARY_DIR, "data");
const CONF = join(SECRETARY_DIR, "configs", "digest.env");
const BACKLOG = join(DATA, "backlog");
const REQ_DIR = join(BACKLOG, "requests");
export const ANS_DIR = join(DATA, "answers");
const LOCK = join(BACKLOG, ".digest-watch.lock");
const SEEN = join(BACKLOG, ".digest-seen.json");    // 各「用途:平台」的 lastRun 與停止狀態、上次清理日
const TRUST = join(BACKLOG, ".trust-review.json");  // 用途三：各合作者上次重評時間
const MAX_ATTEMPTS = 3;
const MAX_AUTO_RESUME = 3;  // 連續停止達此次數後不再自動恢復，只能 --resume
const RETRY_MIN = 10;
const CLAIM_MIN = 30;  // 交出後逾此分鐘未 --complete／--fail／--defer，視為處理中斷，算一次失敗
const BEAT_STALE_SEC = 150;  // 心跳逾此秒數視為卡死（主迴圈每 60 秒寫一次）
const DAY = 86_400_000;
export const KINDS = ["requests", "answers", "trust"] as const;
export type Kind = typeof KINDS[number];
const batchFile = (platform: string) => join(BACKLOG, `.digest-batch.${platform}.json`);

// stopInfo — 停止狀態與說明；舊版字串格式視為已達自動恢復上限，只能手動恢復
export function stopInfo(seen: any, key: string): { reason: string; slot: string; fails: number; auto: boolean; text: string } | null {
  const v = seen.stopped?.[key];
  if (!v) return null;
  const reason = typeof v === "string" ? v : String(v.reason ?? ""), slot = typeof v === "string" ? "" : String(v.slot ?? "");
  const fails = typeof v === "string" ? MAX_AUTO_RESUME : Number(seen.fails?.[key] ?? 0);
  const auto = fails < MAX_AUTO_RESUME;
  return { reason, slot, fails, auto, text: `${key} 已停止（${reason}；連續停止 ${fails} 次；${auto ? "下一個排定時刻自動恢復，或" : "已不再自動恢復，"}排除原因後執行 digest-watch.ts --resume）` };
}

type LogConf = { path: string; keep: number };
type Group = { enabled: boolean; error?: string; at: number[]; days?: Set<number>; minEvidence: number; log: LogConf; stubKeep: number };
export type Conf = { days: Set<number>; from: number; to: number; tz: string; watcherLog: LogConf; groups: Record<Kind, Group> };
type Item = { id: string; path?: string; paths?: string[] };

// readEnv — KEY=VALUE 檔，行尾 # 起為註解
function readEnv(file: string): Record<string, string> {
  const kv: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*([^#]*?)\s*(#.*)?$/);
    if (m) kv[m[1]] = m[2];
  }
  return kv;
}

// posInt — 正整數設定值；空白或未設用預設
function posInt(kv: Record<string, string>, k: string, def: number): number {
  const v = kv[k] === undefined || kv[k] === "" ? def : Number(kv[k]);
  if (!Number.isInteger(v) || v <= 0) throw new Error(`${k} 須為正整數`);
  return v;
}

// hm — "HH:MM" 轉當日分鐘；allow24 時接受 24:00
function hm(s: string, allow24 = false): number {
  const m = s.match(/^(\d\d):(\d\d)$/);
  if (!m || +m[2] > 59 || +m[1] > (allow24 ? 24 : 23)) throw new Error(`時刻不合法：${s}`);
  const v = +m[1] * 60 + +m[2];
  if (v > 1440) throw new Error(`時刻不合法：${s}`);
  return v;
}

// logConf — 紀錄路徑：{date} 恰好一次且在檔名段；相對路徑以資料目錄為基準
function logConf(kv: Record<string, string>, pathKey: string, keepKey: string, def: string): LogConf {
  const raw = kv[pathKey] || def;
  const name = basename(raw);
  if (raw.split("{date}").length !== 2 || !name.includes("{date}")) throw new Error(`${pathKey} 須在檔名內含一次 {date}：${raw}`);
  return { path: isAbsolute(raw) ? raw : join(DATA, raw), keep: posInt(kv, keepKey, 30) };
}

// loadConf — 讀 digest.env；檔案不存在回 null。共用區不合法丟錯；各用途組不合法只標 error、停該用途
export function loadConf(file = CONF): Conf | null {
  if (!existsSync(file)) return null;
  const kv = readEnv(file);
  const days = new Set<number>();
  for (const part of (kv.DIGEST_DAYS || "1-7").split(",")) {
    const m = part.trim().match(/^([1-7])(?:-([1-7]))?$/);
    if (!m || +m[1] > +(m[2] ?? m[1])) throw new Error(`DIGEST_DAYS 不合法：${kv.DIGEST_DAYS}`);
    for (let d = +m[1]; d <= +(m[2] ?? m[1]); d++) days.add(d);
  }
  const h = (kv.DIGEST_HOURS || "").split("-");
  if (h.length !== 2) throw new Error(`DIGEST_HOURS 不合法：${kv.DIGEST_HOURS ?? ""}`);
  const from = hm(h[0]), to = hm(h[1], true);
  if (from >= to) throw new Error("DIGEST_HOURS 須為同日內 起<迄（不跨午夜；整天寫 00:00-24:00）");
  const tz = kv.DIGEST_TZ || "";
  if (!tz) throw new Error("DIGEST_TZ 未設定");
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { throw new Error(`DIGEST_TZ 不合法：${tz}`); }
  const watcherLog = logConf(kv, "WATCHER_LOG", "WATCHER_LOG_KEEP_DAYS", "log/watcher-{date}.log");

  const def = (k: Kind): Group => ({ enabled: false, at: [], minEvidence: 20, stubKeep: 30, log: k === "trust" ? watcherLog : { path: join(DATA, `log/${k === "requests" ? "digest" : "audit"}-{date}.log`), keep: 30 } });
  const groups = { requests: def("requests"), answers: def("answers"), trust: def("trust") };
  const prefix: Record<Kind, string> = { requests: "DIGEST", answers: "AUDIT", trust: "TRUST" };
  const at = (k: string) => {
    const list = (kv[k] || "").split(",").map(s => s.trim()).filter(Boolean).map(s => hm(s)).sort((a, b) => a - b);
    if (!list.length) throw new Error(`${k} 未設定`);
    if (new Set(list).size !== list.length) throw new Error(`${k} 有重複時刻`);
    if (list.some(v => v < from || v >= to)) throw new Error(`${k} 須落在 DIGEST_HOURS 內`);
    return list;
  };
  for (const k of KINDS) {
    const g = groups[k];
    try {
      if (k === "requests") g.log = logConf(kv, "DIGEST_LOG", "DIGEST_LOG_KEEP_DAYS", "log/digest-{date}.log");
      if (k === "answers") { g.log = logConf(kv, "AUDIT_LOG", "AUDIT_LOG_KEEP_DAYS", "log/audit-{date}.log"); g.stubKeep = posInt(kv, "AUDIT_STUB_KEEP_DAYS", 30); }
      if (kv[`${prefix[k]}_ENABLED`] !== "1") continue;
      g.at = at(`${prefix[k]}_AT`);
      // 等級重評每週一次：只在 TRUST_DAY 那天的 TRUST_AT，且該天須在 DIGEST_DAYS 內
      if (k === "trust") {
        const d = Number(kv.TRUST_DAY);
        if (!Number.isInteger(d) || d < 1 || d > 7) throw new Error(`TRUST_DAY 須為 1–7：${kv.TRUST_DAY ?? ""}`);
        if (!days.has(d)) throw new Error("TRUST_DAY 須在 DIGEST_DAYS 內");
        if (g.at.length !== 1) throw new Error("TRUST_AT 只能有一個時刻");
        g.days = new Set([d]);
        g.minEvidence = posInt(kv, "TRUST_MIN_EVIDENCE", 20);
      }
      g.enabled = true;
    } catch (e: any) { g.error = e.message; }
  }
  // 三種紀錄展開後不得同一樣式，免清理時互刪
  const pats = [watcherLog.path, groups.requests.log.path, groups.answers.log.path];
  if (new Set(pats).size !== pats.length) {
    for (const k of ["requests", "answers"] as const) if (pats.indexOf(groups[k].log.path) !== pats.lastIndexOf(groups[k].log.path)) { groups[k].enabled = false; groups[k].error = "紀錄路徑與其他紀錄相同"; }
  }
  return { days, from, to, tz, watcherLog, groups };
}

// zoned — 以設定時區取日期、星期（ISO 1–7）與當日分鐘
export function zoned(tz: string, t = Date.now()): { date: string; dow: number; min: number; hms: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, dow: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday) + 1, min: +p.hour * 60 + +p.minute, hms: `${p.hour}:${p.minute}:${p.second}` };
}

export const inWindow = (c: Conf, t = Date.now()) => { const z = zoned(c.tz, t); return c.days.has(z.dow) && z.min >= c.from && z.min < c.to; };

// latestSlot — 最近一個已過的排定時刻（允許的星期內，往回找 7 天），以時區內 "YYYY-MM-DD HH:MM" 表示，可直接字串比較
export function latestSlot(c: Conf, at: number[], t = Date.now(), days = c.days): string | null {
  for (let d = 0; d <= 7; d++) {
    const z = zoned(c.tz, t - d * DAY);
    if (!days.has(z.dow)) continue;
    const past = at.filter(m => d > 0 || m <= z.min);
    if (past.length) { const m = past[past.length - 1]; return `${z.date} ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; }
  }
  return null;
}

// logFile — 當日紀錄檔路徑
export const logFile = (c: Conf, l: LogConf, t = Date.now()) => l.path.replace("{date}", zoned(c.tz, t).date);

// appendLog — 追加一筆 `<HH:MM:SS> <來源> <事件>` 與內文；寫不進只警告
export function appendLog(c: Conf, l: LogConf, source: string, head: string, body = "") {
  const f = logFile(c, l);
  try {
    mkdirSync(dirname(f), { recursive: true });
    appendFileSync(f, `${zoned(c.tz).hms} ${source} ${head}\n${body ? body.replace(/\n?$/, "\n") : ""}`);
  } catch (e: any) { console.error(`紀錄寫不進 ${f}：${e.message}`); }
}

// cleanLogs — 刪除檔名日期早於保存期限的紀錄：只比對同目錄、樣式完全相符的一般檔案，不遞迴、不跟隨符號連結
export function cleanLogs(c: Conf, l: LogConf, t = Date.now()): string[] {
  const dir = dirname(l.path), [pre, post] = basename(l.path).split("{date}");
  const cutoff = zoned(c.tz, t - l.keep * DAY).date, gone: string[] = [];
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return gone; }
  for (const n of names) {
    if (!n.startsWith(pre) || !n.endsWith(post)) continue;
    const d = n.slice(pre.length, n.length - post.length);
    if (!/^\d{4}-\d\d-\d\d$/.test(d) || isNaN(Date.parse(d)) || d >= cutoff) continue;
    const p = join(dir, n);
    try { if (lstatSync(p).isFile()) { unlinkSync(p); gone.push(n); } } catch {}
  }
  return gone;
}

// field — 請求紀錄表格某欄的值；只認 `| 欄位 | 值 |` 列，不做全文搜尋免誤中進度文字
export function field(md: string, name: string): string | undefined {
  return md.match(new RegExp(`^\\|\\s*${name}\\s*\\|\\s*(.*?)\\s*\\|\\s*$`, "m"))?.[1];
}

// files — 目錄下一層的一般檔（拒絕符號連結）
function files(dir: string, ext: string): string[] {
  const out: string[] = [];
  let subs: string[] = [];
  try { subs = readdirSync(dir); } catch { return out; }
  for (const s of subs) {
    const d = join(dir, s);
    try { if (!lstatSync(d).isDirectory()) continue; } catch { continue; }
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      try { if (f.endsWith(ext) && lstatSync(p).isFile()) out.push(p); } catch {}
    }
  }
  return out;
}

// requestRecords — 請求紀錄：平台（缺欄的舊檔視為 telegram）、身分、狀態、彙報欄、請求方 user ID
export function requestRecords(dir = REQ_DIR) {
  return files(dir, ".md").flatMap(p => {
    let md: string;
    try { md = readFileSync(p, "utf8"); } catch { return []; }
    const src = field(md, "來源")?.match(/^(-?\d+)\s*／\s*(\d+)/);
    if (!src) return [];
    const platform = field(md, "平台") || "telegram";
    const notified = field(md, "負責人彙報");
    return [{ p, platform, id: `${platform}:${src[1]}:${src[2]}`, status: field(md, "狀態"), pending: notified === undefined || notified.startsWith("未通知"), uid: field(md, "請求方")?.match(/（(\d+)）/)?.[1], mtime: statSync(p).mtimeMs }];
  });
}

// answerStubs — 回覆存根：data/answers/<平台>/<chat_id>/<訊息 ID>.json
export function answerStubs(platform: string, dir = ANS_DIR) {
  return files(join(dir, platform), ".json").flatMap(p => {
    try { const s = JSON.parse(readFileSync(p, "utf8")); return [{ p, s, mtime: statSync(p).mtimeMs }]; } catch { return []; }
  });
}

// ownerIds — internal.md〈負責人〉該平台的 user ID 與私訊聊天室 ID（Telegram 私訊 chat_id 即 user ID）
export function ownerIds(platform: string, file = join(DATA, "internal.md")): { users: Set<string>; dms: Set<string> } {
  const users = new Set<string>(), dms = new Set<string>();
  let md = "";
  try { md = readFileSync(file, "utf8"); } catch { return { users, dms }; }
  const sec = md.split(/^## /m).find(s => s.startsWith("負責人"));
  const rows = (sec ?? "").split("\n").filter(l => l.trim().startsWith("|")).map(l => l.trim().replace(/^\||\|$/g, "").split("|").map(x => x.trim()));
  if (rows.length < 3) return { users, dms };
  const head = rows[0], col = (n: string) => head.indexOf(n);
  const [u, dm] = platform === "discord" ? [col("Discord user ID"), col("Discord 私訊頻道 ID")] : [col("user ID"), col("user ID")];
  for (const r of rows.slice(2)) {
    if (/^-?\d+$/.test(r[u] ?? "")) users.add(r[u]);
    if (/^-?\d+$/.test(r[dm] ?? "")) dms.add(r[dm]);
  }
  return { users, dms };
}

// candidates — 某用途某平台本輪的候選；trust 另需上次重評時間與最少證據筆數
export function candidates(kind: Kind, platform: string, trust: any = {}, minEvidence = 20): Item[] {
  if (kind === "requests") return requestRecords().filter(r => r.platform === platform && r.status === "未處理" && r.pending)
    .sort((a, b) => a.mtime - b.mtime).map(r => ({ id: r.id, path: r.p.slice(DATA.length + 1) }));
  if (kind === "answers") return answerStubs(platform)
    .filter(({ s }) => s?.audit?.status === "未檢核" || (s?.audit?.status === "有問題" && s?.audit?.notified !== true))
    .sort((a, b) => String(a.s.sentAt).localeCompare(String(b.s.sentAt))).map(({ p, s }) => ({ id: `${platform}:${s.chatId}:${s.messageIds?.[0]}`, path: p.slice(DATA.length + 1) }));
  // trust：證據（請求紀錄＋已檢核的回覆存根）累計達 minEvidence 筆、且上次重評後有更動的合作者；負責人與無 user ID 者不評
  const owner = ownerIds(platform).users, by = new Map<string, { paths: string[]; fresh: boolean }>();
  const add = (uid: string | undefined, p: string, mtime: number) => {
    if (!uid || owner.has(uid)) return;
    const e = by.get(uid) ?? { paths: [], fresh: false };
    e.paths.push(p.slice(DATA.length + 1));
    e.fresh ||= mtime > (trust.people?.[`${platform}:${uid}`]?.at ?? 0);
    by.set(uid, e);
  };
  for (const r of requestRecords()) if (r.platform === platform) add(r.uid, r.p, r.mtime);
  for (const a of answerStubs(platform)) if (a.s?.audit?.status && a.s.audit.status !== "未檢核") add(a.s.askerId, a.p, a.mtime);
  return [...by].filter(([, e]) => e.fresh && e.paths.length >= minEvidence).map(([uid, e]) => ({ id: `${platform}:${uid}`, paths: e.paths }));
}

const readJsonFile = (f: string, def: any) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return def; } };
// writeJsonFile — 先寫暫存檔再 rename，讀取端不會讀到寫一半的內容
const writeJsonFile = (f: string, v: any) => {
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(v, null, 2)); renameSync(tmp, f);
};

// backlog — 各平台各用途的積壓摘要（含未接上的平台與已停止者），給初始 prompt
export function backlog(c: Conf, platforms: string[]): string[] {
  const seen = readJsonFile(SEEN, {});
  const all = new Set([...platforms, ...requestRecords().map(r => r.platform), ...(() => { try { return readdirSync(ANS_DIR); } catch { return []; } })()]);
  const lines: string[] = [];
  for (const p of [...all].sort()) {
    const parts: string[] = [];
    const req = requestRecords().filter(r => r.platform === p && r.status === "未處理" && r.pending).length;
    const ans = answerStubs(p).filter(a => a.s?.audit?.status === "未檢核").length;
    if (req) parts.push(`未通知請求 ${req}`);
    if (ans) parts.push(`未檢核回答 ${ans}`);
    for (const k of KINDS) {
      const g = c.groups[k], slot = g.enabled ? latestSlot(c, g.at, Date.now(), g.days) : null;
      if (k !== "requests" && slot && (seen.lastRun?.[`${k}:${p}`] ?? "") < slot) parts.push(`${k} 待補跑（${slot}）`);
    }
    for (const k of KINDS) {
      const st = stopInfo(seen, `${k}:${p}`), n = seen.fails?.[`${k}:${p}`];
      if (st) parts.push(st.text);
      else if (n) parts.push(`${k} 已自動恢復、待成功（連續停止 ${n} 次）`);
    }
    if (!platforms.includes(p)) parts.push("本次未接上，不處理");
    if (parts.length) lines.push(`${p}：${parts.join("、")}`);
  }
  for (const k of KINDS) if (c.groups[k].error) lines.push(`${k} 設定無效，已停用：${c.groups[k].error}`);
  return lines;
}

// digestStatus — 給 check-setup.ts 的設定與停止狀態：[狀態, 訊息]；不改任何檔
export function digestStatus(file = CONF): [string, string][] {
  if (!existsSync(file)) return [["INFO", "未設定（選用，見 setup.md〈定時彙報〉）"]];
  let c: Conf;
  try { c = loadConf(file)!; } catch (e: any) { return [["WARN", `configs/digest.env 共用區不合法，watcher 不會啟動：${e.message}`]]; }
  const out: [string, string][] = [];
  for (const k of KINDS) if (c.groups[k].error) out.push(["WARN", `${k} 設定不合法，已停用：${c.groups[k].error}`]);
  const on = KINDS.filter(k => c.groups[k].enabled);
  out.push(["INFO", on.length ? `已啟用：${on.join("、")}` : "三個用途皆未啟用"]);
  const seen = readJsonFile(SEEN, {});
  for (const key of Object.keys(seen.stopped ?? {})) out.push(["WARN", stopInfo(seen, key)!.text]);
  return out;
}

// watcherState — 鎖檔記的 watcher：程序在（比對啟動時間，pid 被重用時不誤判）且心跳未逾時才算在跑；程序在但心跳逾時為卡死
function watcherState(): { state: "none" | "running" | "stale"; pid?: number } {
  try {
    const l = JSON.parse(readFileSync(LOCK, "utf8"));
    if (l.pid === process.pid || !alive(l.pid) || procStart(l.pid) !== l.start) return { state: "none" };
    return { state: Date.now() - Number(l.beat ?? 0) > BEAT_STALE_SEC * 1000 ? "stale" : "running", pid: l.pid };
  } catch { return { state: "none" }; }
}
const running = () => watcherState().state === "running";

// beat — 寫鎖檔兼心跳
const beat = () => writeJsonFile(LOCK, { pid: process.pid, start: procStart(process.pid), beat: Date.now() });

// gone — 等程序結束，最多 ms 毫秒；以啟動時間比對，pid 被重用也算已結束
function gone(pid: number, start: string, ms: number): boolean {
  for (const end = Date.now() + ms; Date.now() < end; Bun.sleepSync(100)) if (!alive(pid) || procStart(pid) !== start) return true;
  return !alive(pid) || procStart(pid) !== start;
}

// lock — 單一實例：判定與寫鎖在互斥檔內完成，免兩支同時接手；卡死的舊 watcher 確認結束後才接手
function lock(): boolean {
  const mutex = `${LOCK}.acq`, me = `${process.pid} ${procStart(process.pid)}`;
  // 互斥檔記持有者；持有者已不在（取鎖中途崩潰）才回收，不以檔齡判定
  try {
    const [pid, ...st] = readFileSync(mutex, "utf8").split(" ");
    if (!alive(Number(pid)) || procStart(Number(pid)) !== st.join(" ")) unlinkSync(mutex);
  } catch {}
  let fd: number;
  try { mkdirSync(dirname(LOCK), { recursive: true }); fd = openSync(mutex, "wx"); writeFileSync(fd, me); } catch { return false; }
  try {
    const w = watcherState();
    if (w.state === "running") return false;
    if (w.state === "stale" && w.pid) {
      const start = procStart(w.pid);
      terminate(w.pid);
      if (!gone(w.pid, start, 5_000)) { try { process.kill(w.pid, "SIGKILL"); } catch {} }
      if (!gone(w.pid, start, 2_000)) return false;
    }
    beat();
  } finally { closeSync(fd); try { if (readFileSync(mutex, "utf8") === me) unlinkSync(mutex); } catch {} }
  process.on("exit", () => { try { if (JSON.parse(readFileSync(LOCK, "utf8")).pid === process.pid) unlinkSync(LOCK); } catch {} });
  return true;
}

function main(): number {
  const args = process.argv.slice(2), mode = args[0];
  const platforms = (args[args.indexOf("--platforms") + 1] ?? "").split(",").map(s => s.trim()).filter(s => /^[a-z]+$/.test(s));
  // --configured：只看設定檔在不在，開關與內容由各 hook 執行時自行判斷，中途改設定不必重開 session
  if (mode === "--configured") {
    if (!existsSync(CONF)) return 1;
    try { const c = loadConf(); for (const k of KINDS) if (c?.groups[k].error) console.error(`定時彙報 ${k} 設定無效，已停用：${c.groups[k].error}`); }
    catch (e: any) { console.error(`定時彙報設定無效（${CONF}）：${e.message}`); }
    return 0;
  }
  let conf: Conf | null;
  // Stop hook 結束碼 2 會擋下回合，設定無效時改回 0 只放行
  try { conf = loadConf(); } catch (e: any) { console.error(`定時彙報設定無效（${CONF}）：${e.message}`); return mode === "--stop-hook" ? 0 : 2; }
  const self = import.meta.path, watchCmd = `bun ${JSON.stringify(self)} --watch --platforms ${platforms.join(",")}`;

  if (mode === "--reviewed") {
    const t = readJsonFile(TRUST, {}); t.people ??= {};
    for (const id of args.slice(1)) if (/^[a-z]+:-?\d+$/.test(id)) t.people[id] = { at: Date.now() };
    writeJsonFile(TRUST, t); return 0;
  }
  // --resume：停止的鍵連同 lastRun 一起清，讓它立即重新具備到期資格，不必等下一個排定時刻
  if (mode === "--resume") {
    const s = readJsonFile(SEEN, {});
    for (const k of Object.keys(s.stopped ?? {})) if (s.lastRun) delete s.lastRun[k];
    delete s.stopped; delete s.fails; writeJsonFile(SEEN, s); console.log("已清除停止狀態"); return 0;
  }
  // 批次子命令：先核對平台與批次 ID，免處理到已被取代的舊批
  const [bp, bid] = [args[1], args[2]], bf = batchFile(bp ?? ""), bb = /^[a-z]+$/.test(bp ?? "") ? readJsonFile(bf, null) : null;
  const batchOk = () => { if (bb && bb.batchId === bid) return true; console.error(`找不到 ${bp} 的批次 ${bid}`); return false; };
  // --complete：刪批次檔、連續停止次數歸零；批次檔消失本身不算成功訊號
  if (mode === "--complete") {
    if (!batchOk()) return 2;
    const p = bp, b = bb, f = bf;
    const s = readJsonFile(SEEN, {});
    if (s.fails) delete s.fails[`${b.kind}:${p}`];
    writeJsonFile(SEEN, s); unlinkSync(f);
    return 0;
  }
  // --stop-hook：hook 觸發的續跑回合（stop_hook_active）一律放行，免掛起失敗時反覆擋下
  if (mode === "--stop-hook") {
    let input: any = {};
    try { input = JSON.parse(readFileSync(0, "utf8")); } catch {}
    if (input.stop_hook_active || !platforms.length || !conf || !KINDS.some(k => conf!.groups[k].enabled) || running()) return 0;
    console.log(JSON.stringify({ decision: "block", reason: `定時彙報 watcher 未在執行：請以背景指令（run_in_background）執行 ${watchCmd}，掛起後即可結束本回合` }));
    return 0;
  }
  if (!conf) { if (mode !== "--prompt") console.error("定時彙報未設定（configs/digest.env 不存在）"); return mode === "--prompt" ? 0 : 2; }
  let c = conf;
  const enabled = KINDS.filter(k => c.groups[k].enabled);

  // --log：Claude 記呈報內容；trust 記在 watcher 運作紀錄
  // --fail：attempts 加 1、解除交出狀態並記失敗（不含內文）；--defer：只解除交出狀態
  if (mode === "--fail" || mode === "--defer") {
    if (!batchOk()) return 2;
    delete bb.emittedAt;
    if (mode === "--fail") {
      bb.attempts = (bb.attempts ?? 0) + 1;
      const l = bb.kind === "trust" ? c.watcherLog : c.groups[bb.kind as Kind].log;
      appendLog(c, l, "claude", `send failed batch=${bid} attempts=${bb.attempts}: ${args.slice(3).join(" ")}`);
    }
    writeJsonFile(bf, bb);
    return 0;
  }
  if (mode === "--log") {
    const k = args[1] as Kind;
    if (!KINDS.includes(k)) { console.error("用法：--log requests|answers|trust <標頭> < 內文"); return 2; }
    appendLog(c, c.groups[k].log, "claude", args.slice(2).join(" "), readFileSync(0, "utf8"));
    return 0;
  }
  // --prompt：啟動器帶進 session 的初始 prompt；全未啟用或無平台不印，啟動器即不帶
  if (mode === "--prompt") {
    for (const k of KINDS) if (c.groups[k].error) console.error(`定時彙報 ${k} 設定無效，已停用：${c.groups[k].error}`);
    if (!enabled.length || !platforms.length) return 0;
    const lines = backlog(c, platforms);
    console.log(`定時彙報已啟用（${enabled.join("、")}）：請以背景指令（run_in_background）執行 ${watchCmd}，結束時依其輸出處理；本則不需其他回覆。${lines.length ? `\n目前積壓（只供負責人在終端機知悉）：\n- ${lines.join("\n- ")}` : ""}`);
    return 0;
  }
  if (mode !== "--watch" || !platforms.length) { console.error("用法：bun digest-watch.ts --prompt|--watch --platforms discord,telegram | --log <kind> <標頭> | --resume"); return 2; }
  if (!enabled.length) { console.error("定時彙報三種用途皆未啟用"); return 2; }
  if (!lock()) { console.error("已有 watcher 在跑"); return 3; }

  const wlog = (head: string) => appendLog(c, c.watcherLog, "watcher", head);
  // emit：記交出時間後印給 Claude；先重新掛起再處理，交出中的批次由 CLAIM_MIN 防重交
  const emit = (b: any): number => {
    b.emittedAt = Date.now(); writeJsonFile(batchFile(b.platform), b);
    const log = b.kind === "trust" ? logFile(c, c.watcherLog) : logFile(c, c.groups[b.kind as Kind].log);
    console.log(`digest: kind=${b.kind} platform=${b.platform} items=${b.items.length} batch=${batchFile(b.platform)} batchId=${b.batchId} log=${log}`);
    console.log(`請先以背景指令重新掛起 watcher：${watchCmd}；再載入 mh-${b.platform}-ai-team skill，依 collaboration-flows.md〈定時彙報〉處理本批`);
    return 0;
  };
  for (const k of KINDS) if (c.groups[k].error) wlog(`設定無效 ${k}：${c.groups[k].error}`);
  let confRaw = (() => { try { return readFileSync(CONF, "utf8"); } catch { return ""; } })();

  // 主迴圈：每分鐘一輪；時段外只判時間。未完成的批次優先，其次依用途優先序找到期且有候選的「用途＋平台」
  for (let first = true; ; first = false) {
    if (!first) Bun.sleepSync(60_000);
    const now = Date.now(), seen = readJsonFile(SEEN, {});
    // 鎖已被別的 watcher 接手（本程序曾被判卡死）就退出，免兩支並跑
    try { if (JSON.parse(readFileSync(LOCK, "utf8")).pid !== process.pid) { wlog("鎖已由其他 watcher 接手，退出"); return 3; } } catch {}
    beat();
    // 每輪重載設定：內容有變才換用並記一筆；共用區不合法沿用上一份，檔案刪除或三種用途全關即結束（結束碼 2，AI 不重掛）
    const raw = (() => { try { return readFileSync(CONF, "utf8"); } catch { return null; } })();
    if (raw !== confRaw) {
      confRaw = raw ?? "";
      let n: Conf | null = null;
      try { n = loadConf(); } catch (e: any) { wlog(`設定無效，沿用上一份：${e.message}`); }
      if (raw === null || (n && !KINDS.some(k => n!.groups[k].enabled))) {
        const why = raw === null ? "設定檔已刪除" : "三種用途皆未啟用"; wlog(`${why}，結束`); console.error(`定時彙報${why}`); return 2;
      }
      if (n) { c = n; wlog("設定已重載"); for (const k of KINDS) if (c.groups[k].error) wlog(`設定無效 ${k}：${c.groups[k].error}`); }
    }
    seen.lastRun ??= {}; seen.stopped ??= {}; seen.fails ??= {};
    // 每日一次（含啟動）清理過期紀錄與已檢核存根；停用的用途也照其設定清
    const today = zoned(c.tz, now).date;
    if (seen.lastClean !== today) {
      for (const l of [c.watcherLog, c.groups.requests.log, c.groups.answers.log]) for (const n of cleanLogs(c, l, now)) wlog(`清理 ${n}`);
      const stubPlatforms = (() => { try { return readdirSync(ANS_DIR); } catch { return []; } })();
      for (const p of stubPlatforms) for (const a of answerStubs(p)) {
        // 未檢核與「有問題但未通知」者不刪，免待通知項目被清掉；明確停用回答檢核才不再保留（設定不合法照樣保留）
        const st = a.s?.audit?.status, open = (c.groups.answers.enabled || !!c.groups.answers.error) && (st === "未檢核" || (st === "有問題" && a.s?.audit?.notified !== true));
        if (!open && now - Date.parse(a.s?.sentAt ?? "") > c.groups.answers.stubKeep * DAY) try { unlinkSync(a.p); } catch {}
      }
      seen.lastClean = today; writeJsonFile(SEEN, seen);
    }
    if (!inWindow(c, now)) continue;

    // 未完成的批次：失敗達上限停該「用途＋平台」；有失敗過者隔 RETRY_MIN 分鐘再交回，等待中只擋該平台
    const waiting = new Set<string>();
    for (const p of platforms) {
      const f = batchFile(p), b = readJsonFile(f, null);
      if (!b) continue;
      const key = `${b.kind}:${p}`;
      // 該用途已停用（含設定不合法）：丟棄批次檔，不交回；項目狀態仍在紀錄裡，重新啟用後照常挑出
      if (!c.groups[b.kind as Kind]?.enabled) { try { unlinkSync(f); } catch {} wlog(`丟棄 ${key}：用途已停用（batch=${b.batchId}）`); continue; }
      if ((b.attempts ?? 0) >= MAX_ATTEMPTS) {
        // 停止記當下的最近排定時刻，出現更新的時刻才自動恢復；連續停止次數另記，恢復時不清
        const g = c.groups[b.kind as Kind];
        seen.fails[key] = (seen.fails[key] ?? 0) + 1;
        seen.stopped[key] = { reason: `同一批失敗 ${b.attempts} 次`, slot: (g ? latestSlot(c, g.at, now, g.days) : null) ?? "" };
        writeJsonFile(SEEN, seen); unlinkSync(f);
        wlog(`停止 ${key}：同一批失敗 ${b.attempts} 次（batch=${b.batchId}，連續停止 ${seen.fails[key]} 次）`);
        continue;
      }
      if (b.emittedAt) {
        if (now - b.emittedAt < CLAIM_MIN * 60_000) { waiting.add(p); continue; }
        // 交出逾時仍未回報：視為處理中斷，算一次失敗，下一輪依重試或停止規則處理
        b.attempts = (b.attempts ?? 0) + 1; delete b.emittedAt; writeJsonFile(f, b);
        wlog(`逾時 ${key}：交出 ${CLAIM_MIN} 分鐘未回報，attempts=${b.attempts}（batch=${b.batchId}）`);
        waiting.add(p); continue;
      }
      if (b.attempts && now - statSync(f).mtimeMs < RETRY_MIN * 60_000) { waiting.add(p); continue; }
      wlog(`交回 ${key} items=${b.items.length} attempts=${b.attempts ?? 0} batch=${b.batchId}`);
      return emit(b);
    }

    const trust = readJsonFile(TRUST, {});
    for (const k of KINDS.filter(k => c.groups[k].enabled)) for (const p of platforms) {
      const key = `${k}:${p}`, g = c.groups[k];
      if (waiting.has(p)) continue;
      const slot = latestSlot(c, g.at, now, g.days);
      // 自動恢復：停止後出現更新的排定時刻、且連續停止未達上限
      const st = stopInfo(seen, key);
      if (st) {
        if (!st.auto || !slot || slot <= st.slot) continue;
        delete seen.stopped[key]; writeJsonFile(SEEN, seen);
        wlog(`自動恢復 ${key}（連續停止 ${st.fails} 次，時刻 ${slot}）`);
      }
      if (!slot || (seen.lastRun[key] ?? "") >= slot) continue;
      const items = candidates(k, p, trust, g.minEvidence);
      seen.lastRun[key] = slot; writeJsonFile(SEEN, seen);  // 放行即記：未送完的項目由批次檔重試保證，不靠 lastRun
      if (!items.length) continue;
      const b = { batchId: new Date(now).toISOString(), kind: k, platform: p, attempts: 0, items };
      wlog(`放行 ${key} items=${items.length} batch=${b.batchId}`);
      return emit(b);
    }
  }
}

if (import.meta.main) process.exit(main());
