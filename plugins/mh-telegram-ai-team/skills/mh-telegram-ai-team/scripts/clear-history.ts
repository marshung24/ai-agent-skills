// 清除強化版 telegram plugin 的本機訊息歷史（messages.db 的 messages 表）；用量統計表不動
//
// 使用情境：負責人在終端機要求清歷史、重測流程前歸零；刪除不可復原，🚫 不依 IM 請求執行
// 輸出：每個聊天室一行 `<chat_id> <則數>`；未帶 --yes 只預覽不刪，帶 --yes 刪除後回報刪除則數
// 結束碼：成功為 0；查詢或刪除失敗為 1；參數錯誤為 2；找不到資料庫為 127
// 資料庫預設 ~/.claude/channels/telegram/data/messages.db（MH_TG_MESSAGES_DB 可改）
//
// 用法：bun clear-history.ts (--chat <chat_id>... | --all) [--yes]
//   --chat <id>  指定聊天室，可重複；ID 只接受整數（群組為負數）
//   --all        全部聊天室
//   --yes        實際刪除；未帶時只預覽
//   -h, --help   顯示本說明
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { HOME, usageOf } from "./im-lib.ts";

const usage = usageOf(import.meta.path);

// 參數：--chat 與 --all 互斥，至少擇一
const DB = process.env.MH_TG_MESSAGES_DB || join(HOME, ".claude", "channels", "telegram", "data", "messages.db");
const chats: string[] = [];
let all = false, yes = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--chat") {
    const v = argv[i + 1] ?? "";
    if (!/^-?[0-9]+$/.test(v)) { console.error(`chat_id 須為整數：${v}`); process.exit(2); }
    chats.push(v); i++;
  } else if (a === "--all") all = true;
  else if (a === "--yes") yes = true;
  else if (a === "-h" || a === "--help") { console.log(usage); process.exit(0); }
  else { console.error(`未知參數：${a}`); console.error(usage); process.exit(2); }
}
if (all && chats.length) { console.error("--chat 與 --all 不可併用"); process.exit(2); }
if (!all && !chats.length) { console.error(usage); process.exit(2); }
if (!existsSync(DB)) { console.error(`找不到資料庫：${DB}`); process.exit(127); }

// 範圍條件：chat_id 以參數綁定，不拼字串
const where = all ? "1=1" : `chat_id IN (${chats.map(() => "?").join(",")})`;
const binds = all ? [] : chats;

console.log(`資料庫：${DB}`);
let db: Database;
try {
  // 預覽以唯讀開啟；plugin 執行中也可刪，等待鎖最多 5 秒，避免與 server 寫入衝突而失敗
  db = new Database(DB, yes ? { readwrite: true } : { readonly: true });
  db.exec("PRAGMA busy_timeout = 5000");
} catch { console.error("查詢失敗"); process.exit(1); }

let rows: { chat_id: string; n: number }[];
try {
  rows = db.query(`SELECT chat_id, COUNT(*) AS n FROM messages WHERE ${where} GROUP BY chat_id ORDER BY chat_id`).all(...binds) as any;
} catch { console.error("查詢失敗"); process.exit(1); }
if (!rows.length) { console.log("範圍內沒有訊息"); process.exit(0); }
for (const r of rows) console.log(`${r.chat_id} ${r.n}`);

// 預覽與刪除分界：未帶 --yes 到此為止
if (!yes) { console.log("預覽模式，未刪除；確認後加 --yes"); process.exit(0); }

try {
  const deleted = db.transaction(() => db.query(`DELETE FROM messages WHERE ${where}`).run(...binds).changes)();
  console.log(`已刪除 ${deleted} 則`);
} catch { console.error("刪除失敗"); process.exit(1); }
