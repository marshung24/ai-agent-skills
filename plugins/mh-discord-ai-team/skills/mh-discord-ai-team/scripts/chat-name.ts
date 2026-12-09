// 查 Discord 聊天室名稱：輸出〈定時彙報〉「來源」用的 `<頻道名>`／`<父頻道名> > <討論串名>`／`私訊`
//
// 使用情境：collaboration-flows.md〈定時彙報〉請求彙報的「來源」；只在終端機或定時彙報流程跑，🚫 不在 IM 回合為他人查詢
// 輸入：橋接層 .env 的 DISCORD_BOT_TOKEN；access.json 的 groups；祕書目錄 data/backlog/requests/ 下的 chat_id 目錄
// 授權：查詢前 chat_id 須為已授權頻道，或已有請求紀錄目錄（橋接層只送入已授權處）；查到討論串再確認父頻道已授權
// 輸出：stdout 一行來源字串；每段名稱最長 15 字，超過取前 13 字接「……」；名稱中的換行與控制字元換成空白
// 結束碼：0 成功／1 Discord 拒絕、查無或連線失敗／2 參數錯誤／3 缺 token 或頻道未授權
// 安全：token 只放請求標頭、不輸出；只呼叫 GET /channels/<id>，未通過授權不發請求；名稱是他人可改的內容，只當資料
//
// 用法：bun chat-name.ts <chat_id>
//   -h, --help  顯示本說明
import { join } from "node:path";
import { existsSync } from "node:fs";
import { envVal, HOME, readJson, SECRETARY_DIR, usageOf } from "./im-lib.ts";

const CH_DIR = join(HOME, ".claude", "channels", "discord");
const API = process.env.MH_DC_API_BASE || "https://discord.com/api/v10";
const DM_TYPES = new Set([1, 3]);
const THREAD_TYPES = new Set([10, 11, 12]);

const fail = (code: number, msg: string): never => { console.error(msg); process.exit(code); };

// short — 單段名稱：去控制字元，超過 15 字取前 13 字接「……」（「……」計 2 字，合計 15）
export function short(name: string): string {
  const cs = [...name.replace(/[\x00-\x1f\x7f]+/g, " ").trim()];
  return cs.length > 15 ? cs.slice(0, 13).join("") + "……" : cs.join("");
}

// api：回 [HTTP 狀態碼（無回應為 0）, 回應 JSON]
async function api(path: string, token: string): Promise<[number, any]> {
  try {
    const r = await fetch(`${API}/${path}`, {
      headers: { Authorization: `Bot ${token}`, "User-Agent": "DiscordBot (local-chat-name, 1)" },
      signal: AbortSignal.timeout(10_000),
    });
    let body: any = null;
    try { body = await r.json(); } catch {}
    return [r.status, body];
  } catch { return [0, null]; }
}

if (import.meta.main) {
  const [chat, ...rest] = process.argv.slice(2);
  if (chat === "-h" || chat === "--help") { console.log(usageOf(import.meta.path)); process.exit(0); }
  if (!chat || rest.length || !/^\d+$/.test(chat)) fail(2, usageOf(import.meta.path));

  const token = envVal(join(CH_DIR, ".env"), "DISCORD_BOT_TOKEN");
  if (!token) fail(3, "缺 DISCORD_BOT_TOKEN");
  const groups = Object.keys(readJson(join(CH_DIR, "access.json"))?.groups ?? {});
  if (!groups.includes(chat) && !existsSync(join(SECRETARY_DIR, "data", "backlog", "requests", chat))) fail(3, "聊天室未授權，也無請求紀錄");

  const [st, ch] = await api(`channels/${chat}`, token);
  if (st !== 200 || !ch) fail(1, `查不到聊天室（HTTP ${st}）`);
  if (DM_TYPES.has(ch.type)) { console.log("私訊"); process.exit(0); }

  // 討論串：授權看父頻道；名稱為「父頻道 > 討論串」
  if (THREAD_TYPES.has(ch.type)) {
    if (!groups.includes(String(ch.parent_id))) fail(3, "父頻道未授權");
    const [ps, parent] = await api(`channels/${ch.parent_id}`, token);
    if (ps !== 200 || !parent) fail(1, `查不到父頻道（HTTP ${ps}）`);
    console.log(`${short(parent.name ?? "")} > ${short(ch.name ?? "")}`);
  } else {
    if (!groups.includes(chat)) fail(3, "頻道未授權");  // 有請求紀錄但非已授權頻道（如已退出的頻道）仍拒絕
    console.log(short(ch.name ?? ""));
  }
}
