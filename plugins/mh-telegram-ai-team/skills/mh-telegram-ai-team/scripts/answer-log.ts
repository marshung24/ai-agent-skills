// 回覆存根：Claude Code PostToolUse hook，IM reply 工具送出成功後寫一份問答存根，供定時彙報的回答檢核（digest-watch.ts answers）
//
// 使用情境：啟動器（launch.ts）以 --settings 掛上，matcher 為兩平台的 reply 工具；兩個 *-ai-team skill 各帶一份相同的本檔
// 輸入：stdin 為 PostToolUse JSON（tool_name、tool_input.chat_id／text／reply_to、tool_response、transcript_path）
// 輸出：data/answers/<平台>/<chat_id>/<首則送出訊息 ID>.json；已存在不覆寫。stdout 不輸出，一律以 0 結束，失敗只在 stderr 警告
// 不記：送出失敗、內文恰為只收件的收件確認、送往負責人私訊；未啟用回答檢核（AUDIT_ENABLED≠1）時整支不做事
//
// 機敏值：提問與回答先遮蔽常見憑證樣式再存（redact）；樣式外的機敏內容無法保證遮蔽，存根只留本機、權限 600
//
// 用法："hooks":{"PostToolUse":[{"matcher":"^mcp__plugin_(discord|telegram)_[a-z]+__reply$","hooks":[{"type":"command","command":"bun","args":["<本檔絕對路徑>"]}]}]}
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANS_DIR, loadConf, ownerIds } from "./digest-watch.ts";

// 只收件的收件確認：一般、寫不進、【測試】三種，「收到！」為舊版
const ACKS = new Set(["收到，謝謝！已記下並轉達負責人。", "收到，謝謝！會轉達負責人。", "收到，謝謝！", "收到！"]);

// sentIds — reply 回傳的送出訊息 ID：`sent (id: X)` 或 `sent N parts (ids: X, Y)`；失敗回空
export function sentIds(resp: unknown): string[] {
  const m = JSON.stringify(resp ?? "").match(/sent (?:\d+ parts )?\(ids?: ([\d, ]+)\)/);
  return m ? m[1].split(",").map(s => s.trim()).filter(Boolean) : [];
}

// redact — 遮蔽常見憑證樣式：私鑰區塊、帶前綴的 API token、Telegram bot token、JWT、Discord token、密碼／金鑰賦值、長隨機字串
export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[已遮蔽]")
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abprs]|glpat|AKIA|AIza)[A-Za-z0-9_\-]{10,}/g, "[已遮蔽]")
    .replace(/\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, "[已遮蔽]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[已遮蔽]")
    .replace(/\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{25,}\b/g, "[已遮蔽]")
    .replace(/((?:password|passwd|pwd|secret|token|api[_-]?key|密碼|金鑰|權杖)\s*[:=：]\s*)\S+/gi, "$1[已遮蔽]")
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, "[已遮蔽]");
}

// question — 在 transcript 中找被回覆的原始入站：只看 Claude Code 由該平台 channel 送進的紀錄（origin.kind=channel、server 相符），
//            回合開始前到的記成 user 訊息、回合中途併入的記成 queued_command 附件；內容須以 <channel> 標籤開頭，
//            工具結果、引用與終端機輸入不算；平台、chat_id、message_id 皆相符且唯一才採用
export function question(transcript: string, platform: string, chatId: string, replyTo: string): { text: string; userId: string | null } | null {
  let raw = "";
  try { raw = readFileSync(transcript, "utf8"); } catch { return null; }
  const server = `plugin:${platform}:${platform}`;
  const hits: { text: string; userId: string | null }[] = [];
  for (const line of raw.split("\n")) {
    let e: any;
    try { e = line.trim() ? JSON.parse(line) : null; } catch { continue; }
    // 取入站內文：兩種載體都須由該平台 channel 送進
    let text = "";
    if (e?.type === "user" && e.origin?.kind === "channel" && e.origin.server === server) {
      const c = e.message?.content;
      text = typeof c === "string" ? c : Array.isArray(c) && c.every((b: any) => b?.type === "text") ? c.map((b: any) => b.text).join("") : "";
    } else if (e?.type === "attachment") {
      const a = e.attachment;
      if (a?.type === "queued_command" && a.commandMode === "prompt" && a.isMeta === true && a.origin?.kind === "channel" && a.origin.server === server && typeof a.prompt === "string") text = a.prompt;
    }
    const m = text.match(/^\s*<channel ([^>]*)>([\s\S]*?)<\/channel>/);
    if (!m) continue;
    // 屬性名稱完整比對（前面須是空白或開頭），同名重複視為歧義
    const a = (k: string) => { const v = [...m[1].matchAll(new RegExp(`(?:^|\\s)${k}="([^"]*)"`, "g"))]; return v.length === 1 ? v[0][1] : null; };
    if (a("source") !== server || a("chat_id") !== chatId || a("message_id") !== replyTo) continue;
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
  if (!ids.length || !/^-?\d+$/.test(chatId) || ACKS.has(text.trim())) return;
  if (ownerIds(platform).dms.has(chatId)) return;

  const f = join(ANS_DIR, platform, chatId, `${ids[0]}.json`);
  if (existsSync(f)) return;
  const replyTo = ti.reply_to ? String(ti.reply_to) : null;
  const q = replyTo && input.transcript_path ? question(input.transcript_path, platform, chatId, replyTo) : null;
  mkdirSync(join(ANS_DIR, platform, chatId), { recursive: true });
  writeFileSync(f, JSON.stringify({
    platform, chatId, replyTo, messageIds: ids, sentAt: new Date().toISOString(),
    askerId: q?.userId ?? null, question: q ? redact(q.text) : null, answer: redact(text),
    audit: { status: "未檢核" },
  }, null, 2), { mode: 0o600 });
}

if (import.meta.main) {
  try { await main(); } catch (e: any) { console.error(`answer-log：${e.message}`); }
  process.exit(0);
}
