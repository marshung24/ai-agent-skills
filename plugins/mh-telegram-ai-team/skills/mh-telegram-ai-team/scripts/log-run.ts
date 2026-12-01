// Telegram 執行紀錄：Claude Code Stop hook，每次祕書處理完一則 Telegram 入站即追加一列 JSONL
//
// 輸入：stdin 為 Stop hook JSON（取 session_id、transcript_path、last_assistant_message）
// 輸出：追加到 ${MH_TG_RUNS_LOG:-~/.local/state/mh-telegram-ai-team/runs.jsonl}，stdout 不輸出；一律以 0 結束，失敗只在 stderr 警告
// 紀錄單位：transcript 中最後一則 Telegram 入站之後的所有 assistant 回應（合批時為最後一則的發話者）
// 額度快照經 quota.ts（需 claude CLI，失敗記 null，不影響其餘欄位）
//
// 用法（只掛在接 Telegram 的 session，見 setup.md〈執行紀錄〉）：
//   "hooks":{"Stop":[{"hooks":[{"type":"command","command":"bun","args":["<本檔絕對路徑>"]}]}]}
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOME } from "./im-lib.ts";
import { quota } from "./quota.ts";

const LOG = process.env.MH_TG_RUNS_LOG || join(HOME, ".local", "state", "mh-telegram-ai-team", "runs.jsonl");
const CHANNEL_MARK = '<channel source="plugin:telegram';

// entries：transcript 每行一筆 JSON，壞行略過
function entries(path: string): any[] {
  return readFileSync(path, "utf8").split("\n").flatMap(l => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } });
}
// textOf：使用者訊息的文字（字串，或各區塊的 text 串接）
const textOf = (e: any): string => {
  const c = e?.message?.content;
  return typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => b?.text ?? "").join("") : "";
};
const attr = (tag: string, re: RegExp): string | null => tag.match(re)?.[1] ?? null;

async function main() {
  let input: any = {};
  try { input = JSON.parse(await Bun.stdin.text()); } catch {}
  const transcript: string = input.transcript_path ?? "";
  const session: string = input.session_id ?? "";
  if (!transcript || !existsSync(transcript)) return;

  // 等 transcript 落盤：Stop 時 transcript 可能尚未含最終回應，以 last_assistant_message 結尾比對，最多等 10 秒
  const lastMsg: string = input.last_assistant_message ?? "";
  let complete: boolean | null = null;
  if (lastMsg) {
    complete = false;
    for (let i = 0; i < 20; i++) {
      const tail = entries(transcript).slice(-50);
      const texts = tail.filter(e => e.type === "assistant")
        .flatMap(e => (Array.isArray(e.message?.content) ? e.message.content : []).filter((b: any) => b?.type === "text").map((b: any) => b.text));
      const t = texts.at(-1);
      if (t && lastMsg.endsWith(t)) { complete = true; break; }
      await Bun.sleep(500);
    }
  }

  // 本回合：最後一則 Telegram 入站起算；最後一個真人輸入不是 Telegram 入站（CLI 回合）就不記
  const all = entries(transcript);
  let lastIn = -1;
  all.forEach((e, i) => {
    const c = e?.message?.content;
    if (e.type === "user" && (typeof c === "string" || (Array.isArray(c) && c.some((b: any) => b?.type === "text")))) lastIn = i;
  });
  if (lastIn < 0) return;
  const tag = textOf(all[lastIn]);
  if (!tag.includes(CHANNEL_MARK)) return;
  const asst = all.slice(lastIn + 1).filter(e => e.type === "assistant");
  // 同一次模型呼叫依內容區塊拆成多筆、各帶同一份 usage，須依 message.id 去重才不重複計
  const seen = new Set<string>(), u: any[] = [];
  for (const e of asst) {
    const k = JSON.stringify(e.message?.id ?? null);
    if (!seen.has(k)) { seen.add(k); u.push(e.message?.usage ?? {}); }
  }
  const sum = (k: string) => u.reduce((s, x) => s + (Number(x?.[k]) || 0), 0);
  const replies = asst.flatMap(e => (Array.isArray(e.message?.content) ? e.message.content : [])
    .filter((b: any) => b?.type === "tool_use" && /telegram.*reply/.test(b.name ?? "")).map((b: any) => b.input));
  const mentions = [...new Set(replies.flatMap((r: any) => String(r?.text ?? "").match(/@[A-Za-z0-9_]+/g) ?? []))].sort();
  const run = {
    received_at: attr(tag, /ts="([^"]+)"/),
    chat_id: attr(tag, /chat_id="([^"]+)"/),
    message_id: attr(tag, /message_id="([^"]+)"/),
    from_user: attr(tag, / user="([^"]+)"/),
    from_user_id: attr(tag, /user_id="([^"]+)"/),
    batch_size: Number(attr(tag, /batch_size="([0-9]+)"/) ?? "1"),
    usage: {
      source: "transcript",
      input_tokens: sum("input_tokens"),
      output_tokens: sum("output_tokens"),
      cache_creation_tokens: sum("cache_creation_input_tokens"),
      cache_read_tokens: sum("cache_read_input_tokens"),
      model_calls: u.length,
    },
    replies: replies.length,
    mentions_out: mentions,
  };

  // 額度快照：claude 各窗口剩餘百分比（不是 token 數）；查不到記 null
  let q = null;
  try { q = (await quota(["claude"], () => {})).claude; } catch {}

  mkdirSync(dirname(LOG), { recursive: true });
  const logged_at = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  appendFileSync(LOG, JSON.stringify({ logged_at, session_id: session, ...run, transcript_complete: complete, quota: q }) + "\n");
}

try { await main(); } catch (e: any) { console.error(`[warn] log-run 記錄失敗：${e?.message ?? e}`); }
process.exit(0);
