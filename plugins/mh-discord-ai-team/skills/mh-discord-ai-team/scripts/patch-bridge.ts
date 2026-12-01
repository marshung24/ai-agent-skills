// 官方 discord plugin 補丁：改寫本機副本的 server.ts，補上其他 bot 放行、核准身分與限速
//
// 使用情境：安裝時與每次啟動前執行；官方 plugin 換版本會換成未補強的新目錄，重跑即可補回
// 補丁：P1 放行其他 bot 的訊息（須明確 @ 或命中觸發字）／P2 文字核准只認 allowFrom／P3 非 allowFrom 者限速
// 輸出：每補丁一行 `<檔案> <P1|P2|P3> <已補強|未補強|不相容>`；--apply 另回報是否改寫
// 結束碼：0 全部已補強／1 --check 時可補強但未補強／3 不相容或改寫失敗（原檔不動）／2 參數錯誤／127 未安裝或找不到檔案
// 改寫後須重開接 Discord 的 session 才生效
//
// 用法：bun patch-bridge.ts [--check | --apply] [--file <server.ts>]
//   --check      只判定狀態（預設）
//   --apply      補強；原檔備份為同目錄 server.ts.bak-mh-discord
//   --file <路徑>  指定 server.ts；預設為 installed_plugins.json 記錄的每一個安裝路徑
//   -h, --help   顯示本說明
import { chmodSync, copyFileSync, existsSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { INSTALLED, installPaths, parsePatchArgs, splitLines, usageOf } from "./im-lib.ts";

const PLUGIN_KEY = "discord@claude-plugins-official";
const MARK = "mh-discord-ai-team:patch";
const VER = "v1";
const BACKUP_SUFFIX = ".bak-mh-discord";

// 錨點：官方原文整行比對，上游改寫任一行即判不相容、不盲改
const A_EVENT = "client.on('messageCreate', msg => {";
const A_P1 = "  if (msg.author.bot) return";
const A_FUNC = "async function handleInbound(msg: Message): Promise<void> {";
const A_P3 = "  const chat_id = msg.channelId";
const A_P2 = "  if (permMatch) {";

type State = "patched" | "clean" | "old" | "bad";

const args = parsePatchArgs(process.argv.slice(2), usageOf(import.meta.path));

// 目標清單：同一份 plugin 可能有多個安裝範圍，路徑去重後逐一處理
let targets: string[];
if (args.file) targets = [args.file];
else {
  targets = existsSync(INSTALLED) ? installPaths(PLUGIN_KEY).map(p => join(p, "server.ts")) : [];
  if (!targets.length) { console.error(`${PLUGIN_KEY} 未安裝`); process.exit(127); }
}

const linesOf = (f: string) => splitLines(readFileSync(f, "utf8")).lines;
const lineCount = (ls: string[], want: string) => ls.filter(l => l === want).length;
const hits = (ls: string[], want: string) => ls.filter(l => l.includes(want)).length;

// anchorsOk：錨點各恰一處且前後順序符合（P1 緊接事件、P3 在 gate 之後、文字核准之前）
function anchorsOk(ls: string[]): boolean {
  if ([A_EVENT, A_P1, A_FUNC, A_P3, A_P2].some(a => lineCount(ls, a) !== 1)) return false;
  const [e, b, f, c, d] = [A_EVENT, A_P1, A_FUNC, A_P3, A_P2].map(a => ls.indexOf(a));
  return b === e + 1 && b < f && f < c && c < d;
}

// stateOf：patched（已補強）／clean（未補強、可套用）／old（舊版標記）／bad（不相容）
function stateOf(f: string): State {
  const ls = linesOf(f);
  const total = hits(ls, `${MARK} v`), cur = hits(ls, `${MARK} ${VER} P`);
  if (total === 0) return anchorsOk(ls) ? "clean" : "bad";
  if (cur === 0) return "old";
  if ([1, 2, 3].some(n => hits(ls, `${MARK} ${VER} P${n}`) !== 1)) return "bad";
  return total === 3 ? "patched" : "bad";
}

// report：逐補丁輸出；整檔不是已補強或未補強時，三項一律列不相容
function report(f: string, st: State) {
  const word = st === "patched" ? "已補強" : st === "clean" ? "未補強" : "不相容";
  for (const n of [1, 2, 3]) console.log(`${f} P${n} ${word}`);
}

// HELPERS：插在 messageCreate 之前的純函式；標記之間可單獨抽出測試，時間與身分由參數傳入
const HELPERS = `// mh-discord-ai-team:pure begin
// 其他 bot 的訊息只在本文明確 @ 自己或命中觸發字時放行；自己、webhook、bot 私訊一律不收
function mhAcceptAuthor(m: { authorId: string; isBot: boolean; isWebhook: boolean; isDM: boolean; content: string;
  mentionsSelf: boolean; selfId: string | undefined; patterns: string[] }): boolean {
  if (m.isWebhook || (m.selfId !== undefined && m.authorId === m.selfId)) return false
  if (!m.isBot) return true
  if (m.selfId === undefined || m.isDM) return false
  if (m.mentionsSelf && (m.content.includes(\`<@\${m.selfId}>\`) || m.content.includes(\`<@!\${m.selfId}>\`))) return true
  for (const p of m.patterns) {
    try { if (new RegExp(p, 'i').test(m.content)) return true } catch {}
  }
  return false
}
// 滑動窗限速：每發話者 60 秒 5 則、3600 秒 60 則，跨頻道合計；被擋的不計入
function mhOverLimit(hits: Map<string, number[]>, senderId: string, exempt: boolean, now: number): boolean {
  if (exempt) return false
  const kept = (hits.get(senderId) ?? []).filter(t => now - t < 3_600_000)
  const over = kept.length >= 60 || kept.filter(t => now - t < 60_000).length >= 5
  if (!over) kept.push(now)
  hits.set(senderId, kept)
  return over
}
// 文字核准只認核准名單
function mhCanApprove(allowFrom: string[], senderId: string): boolean {
  return allowFrom.includes(senderId)
}
// mh-discord-ai-team:pure end
const mhHits = new Map<string, number[]>()
`.split("\n");

// render：補強後內容；逐行比對錨點，其餘原樣，沿用原檔換行
function render(src: string): string {
  const { lines, eol } = splitLines(readFileSync(src, "utf8"));
  const m = `${MARK} ${VER}`;
  const out: string[] = [];
  for (const l of lines) {
    if (l === A_EVENT) { out.push(...HELPERS, l); continue; }
    if (l === A_P1) {
      out.push(`  // ${m} P1`,
        "  if (!mhAcceptAuthor({",
        "    authorId: msg.author.id, isBot: msg.author.bot, isWebhook: !!msg.webhookId,",
        "    isDM: msg.channel.type === ChannelType.DM, content: msg.content,",
        "    mentionsSelf: !!client.user && msg.mentions.users.has(client.user.id),",
        "    selfId: client.user?.id, patterns: msg.author.bot ? (loadAccess().mentionPatterns ?? []) : [],",
        "  })) return");
      continue;
    }
    if (l === A_P3) {
      out.push(`  // ${m} P3`,
        "  if (mhOverLimit(mhHits, msg.author.id, result.access.allowFrom.includes(msg.author.id), Date.now())) {",
        "    process.stderr.write(`discord channel: rate limited sender ${msg.author.id}\\n`)",
        "    return",
        "  }", l);
      continue;
    }
    if (l === A_P2) {
      out.push(`  // ${m} P2`, "  if (permMatch && mhCanApprove(result.access.allowFrom, msg.author.id)) {");
      continue;
    }
    out.push(l);
  }
  return out.join(eol);
}

// applyTo：由未補強的來源產生同目錄暫存檔，確認已補強才原子替換；失敗時目標不動、不留暫存檔
function applyTo(dst: string, src: string): boolean {
  const tmp = join(dirname(dst), `.server.ts.mh.${process.pid}.${Date.now()}`);
  try {
    writeFileSync(tmp, render(src), { flag: "wx" });
  } catch {
    console.error(`無法寫入：${dirname(dst)}`); rmSync(tmp, { force: true }); return false;
  }
  try {
    chmodSync(tmp, statSync(dst).mode & 0o7777);
    if (stateOf(tmp) !== "patched") throw new Error("verify");
    if (src === dst) {
      const st = statSync(dst);
      copyFileSync(dst, dst + BACKUP_SUFFIX);
      utimesSync(dst + BACKUP_SUFFIX, st.atime, st.mtime);
    }
    renameSync(tmp, dst);
    return true;
  } catch {
    rmSync(tmp, { force: true }); return false;
  }
}

// 逐檔處理，取最差結果
let worst = 0;
const raise = (n: number) => { if (n > worst) worst = n; };
for (const f of targets) {
  if (!existsSync(f)) { console.error(`找不到 server.ts：${f}`); raise(127); continue; }
  const st = stateOf(f);
  if (args.mode === "check") {
    report(f, st);
    raise(st === "patched" ? 0 : st === "clean" ? 1 : 3);
    continue;
  }
  // 補強：已補強不動；舊版標記須有未補強的備份才重做
  if (st === "patched") { report(f, st); console.log("已是補強狀態，未改寫"); continue; }
  let src: string | null = null;
  if (st === "clean") src = f;
  else if (st === "old" && existsSync(f + BACKUP_SUFFIX) && stateOf(f + BACKUP_SUFFIX) === "clean") src = f + BACKUP_SUFFIX;
  if (!src) {
    report(f, st); console.error(`與本補丁不相容，未改寫；可能是上游改版，請更新本 skill：${f}`); raise(3); continue;
  }
  if (applyTo(f, src)) {
    report(f, "patched"); console.log(`已改寫（備份：${f}${BACKUP_SUFFIX}）；重開接 Discord 的 session 後生效`);
  } else {
    report(f, st); console.error(`改寫失敗，原檔不動：${f}`); raise(3);
  }
}
process.exit(worst);
