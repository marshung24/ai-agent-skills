// 回覆存根：Claude Code PostToolUse hook，IM reply 工具送出成功後寫一份問答存根，供定時彙報的回答檢核（digest-watch.ts answers）
//
// 使用情境：啟動器（launch.ts）以 --settings 掛上，matcher 為兩平台的 reply 工具；兩個 *-ai-team skill 各帶一份相同的本檔
// 輸入：stdin 為 PostToolUse JSON（tool_name、tool_input.chat_id／text／reply_to、tool_response、transcript_path）
// 輸出：data/answers/<平台>/<chat_id>/<首則送出訊息 ID>.json；已存在不覆寫。stdout 不輸出，一律以 0 結束，失敗只在 stderr 警告
// 不記：送出失敗、內文恰為「收到！」、送往負責人私訊；未啟用回答檢核（AUDIT_ENABLED≠1）時整支不做事
//
// 用法："hooks":{"PostToolUse":[{"matcher":"^mcp__plugin_(discord|telegram)_[a-z]+__reply$","hooks":[{"type":"command","command":"bun \"<本檔絕對路徑>\""}]}]}
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANS_DIR, loadConf, ownerIds } from "./digest-watch.ts";

// sentIds — reply 回傳的送出訊息 ID：`sent (id: X)` 或 `sent N parts (ids: X, Y)`；失敗回空
export function sentIds(resp: unknown): string[] {
  const m = JSON.stringify(resp ?? "").match(/sent (?:\d+ parts )?\(ids?: ([\d, ]+)\)/);
  return m ? m[1].split(",").map(s => s.trim()).filter(Boolean) : [];
}

// question — 在 transcript 中找被回覆的原始入站：只看使用者文字訊息開頭的 <channel> 標籤（工具結果與引用內的不算），
//            平台、chat_id、message_id 皆相符且唯一才採用
export function question(transcript: string, platform: string, chatId: string, replyTo: string): { text: string; userId: string | null } | null {
  let raw = "";
  try { raw = readFileSync(transcript, "utf8"); } catch { return null; }
  const hits: { text: string; userId: string | null }[] = [];
  for (const line of raw.split("\n")) {
    let e: any;
    try { e = line.trim() ? JSON.parse(line) : null; } catch { continue; }
    if (e?.type !== "user") continue;
    const c = e.message?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) && c.every((b: any) => b?.type === "text") ? c.map((b: any) => b.text).join("") : "";
    const m = text.match(/^\s*<channel ([^>]*)>([\s\S]*?)<\/channel>/);
    if (!m) continue;
    const a = (k: string) => m[1].match(new RegExp(`\\b${k}="([^"]*)"`))?.[1] ?? null;
    if (a("source") !== `plugin:${platform}:${platform}` || a("chat_id") !== chatId || a("message_id") !== replyTo) continue;
    hits.push({ text: m[2].trim(), userId: a("user_id") });
  }
  return hits.length === 1 ? hits[0] : null;
}

async function main() {
  let input: any = {};
  try { input = JSON.parse(await Bun.stdin.text()); } catch { return; }
  const platform = String(input.tool_name ?? "").match(/^mcp__plugin_(discord|telegram)_[a-z]+__reply$/)?.[1];
  if (!platform) return;
  try { if (!loadConf()?.groups.answers.enabled) return; } catch { return; }
  const ti = input.tool_input ?? {}, chatId = String(ti.chat_id ?? ""), text = String(ti.text ?? "");
  const ids = sentIds(input.tool_response);
  if (!ids.length || !/^-?\d+$/.test(chatId) || text.trim() === "收到！") return;
  if (ownerIds(platform).dms.has(chatId)) return;

  const f = join(ANS_DIR, platform, chatId, `${ids[0]}.json`);
  if (existsSync(f)) return;
  const replyTo = ti.reply_to ? String(ti.reply_to) : null;
  const q = replyTo && input.transcript_path ? question(input.transcript_path, platform, chatId, replyTo) : null;
  mkdirSync(join(ANS_DIR, platform, chatId), { recursive: true });
  writeFileSync(f, JSON.stringify({
    platform, chatId, replyTo, messageIds: ids, sentAt: new Date().toISOString(),
    askerId: q?.userId ?? null, question: q?.text ?? null, answer: text,
    audit: { status: "未檢核" },
  }, null, 2));
}

if (import.meta.main) {
  try { await main(); } catch (e: any) { console.error(`answer-log：${e.message}`); }
  process.exit(0);
}
