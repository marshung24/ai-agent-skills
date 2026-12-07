// 建立 Telegram 話題（forum topic）：討論串開串專用，只建立、不發訊；第一篇由 reply 帶 thread_id 送出
//
// 使用情境：見 collaboration-flows.md〈詢問與討論〉「討論串」；群組須已啟用話題，bot 為管理員且有 can_manage_topics
// 輸入：橋接層 .env 的 TELEGRAM_BOT_TOKEN；access.json 的 groups（只接受已授權群組）
// 輸出：成功時 stdout 一行話題 ID（message_thread_id）；bot 另有 can_manage_topics 以外的管理權限時 stderr 警告
// 結束碼：0 成功／1 Telegram 拒絕、權限不足或查不到權限／2 參數錯誤／3 缺 token 或群組未授權／
//         4 建立結果不明（逾時或連線中斷），🚫 不得重試，先到群組確認是否已建立
// 安全：token 只進請求網址、不輸出；只呼叫 getChatMember 與 createForumTopic，不碰 getUpdates／webhook
//
// 用法：bun create-topic.ts <群組 ID> <話題名稱>
//   -h, --help  顯示本說明
import { join } from "node:path";
import { envVal, HOME, readJson, usageOf } from "./im-lib.ts";

const CH_DIR = join(HOME, ".claude", "channels", "telegram");
const API = process.env.MH_TG_API_BASE || "https://api.telegram.org";
// 任何管理員都隱含 can_manage_chat；can_be_edited 是他人能否改 bot 權限，不算 bot 的能力
const ALLOWED_RIGHTS = new Set(["can_manage_topics", "can_manage_chat", "can_be_edited"]);

const fail = (code: number, msg: string): never => { console.error(msg); process.exit(code); };

const [chat, name, ...rest] = process.argv.slice(2);
if (chat === "-h" || chat === "--help") { console.log(usageOf(import.meta.path)); process.exit(0); }
if (!chat || name === undefined || rest.length) fail(2, usageOf(import.meta.path));
if (!/^-\d+$/.test(chat)) fail(2, "群組 ID 須為負整數");
const len = [...name].length;
if (len < 1 || len > 128) fail(2, `話題名稱須為 1～128 字元，目前 ${len}`);

const token = envVal(join(CH_DIR, ".env"), "TELEGRAM_BOT_TOKEN");
if (!token) fail(3, "缺 TELEGRAM_BOT_TOKEN");
if (!readJson(join(CH_DIR, "access.json"))?.groups?.[chat]) fail(3, "群組未在 access.json 授權");
const hide = (s: string) => s.split(token).join("***");

// call — 呼叫 Bot API；回傳 result，Telegram 明確拒絕時以結束碼 1 結束；連線中斷或回應讀不完整則拋出，交由呼叫端分流
async function call(method: string, body: Record<string, unknown>): Promise<any> {
  const r = await fetch(`${API}/bot${token}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  });
  const j: any = await r.json();
  if (!r.ok || j?.ok !== true) fail(1, hide(`${method} 失敗（HTTP ${r.status}）：${j?.description ?? "未說明"}`));
  return j.result;
}

// 權限：bot ID 即 token 冒號前的數字；非管理員或缺 can_manage_topics 不建，多出的管理權限只警告
let me: any;
try { me = await call("getChatMember", { chat_id: chat, user_id: Number(token.split(":")[0]) }); }
catch (e) { fail(1, hide(`查不到 bot 權限：${(e as Error).message}`)); }
if (me?.status !== "administrator" || me.can_manage_topics !== true) fail(1, "bot 不是管理員或沒有 can_manage_topics，請負責人在群組設定");
const extra = Object.keys(me).filter(k => k.startsWith("can_") && me[k] === true && !ALLOWED_RIGHTS.has(k));
if (extra.length) console.error(`警告：bot 另有管理權限 ${extra.join("、")}，應只給 can_manage_topics`);

// 建立：請求送出後的例外分不出是否已建立，以結束碼 4 要求人工確認、不重試
let topic: any;
try { topic = await call("createForumTopic", { chat_id: chat, name }); }
catch (e) { fail(4, hide(`建立結果不明，請勿重試，先到群組確認：${(e as Error).message}`)); }
if (typeof topic?.message_thread_id !== "number") fail(1, "回應缺 message_thread_id");
console.log(topic.message_thread_id);
