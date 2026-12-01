// Claude／Codex 訂閱額度剩餘查詢：唯讀，走各 CLI 官方的非互動額度介面，不啟動對話、不消耗額度
//
// 使用情境：祕書回答「還剩多少額度」、承接任務前評估餘量；mh-telegram-ai-team 的 log-run 以本檔取額度快照
// 各 *-ai-team skill 各帶一份、內容須一致（make validate 檢查）
// 輸出：預設每個額度窗一行 `<ai> <窗口>：剩 N%（重置 <時間>）`；--json 為 {"claude":[…],"codex":[…]}
//   每窗 {window, remain_pct, resets}；查不到的 AI 值為 null。只有剩餘百分比，無法換算成剩餘 token 數
// 結束碼：至少一支查得為 0，全數查不到為 1；參數錯誤為 2
// 各 AI 需其 CLI 已登入，未安裝者略過
//
// 用法：bun quota.ts [--json] [claude] [codex]   未指定 AI 時查全部
//   --json      機器可讀輸出
//   -h, --help  顯示本說明
import { cliArgv, usageOf } from "./im-lib.ts";

export type Win = { window: string; remain_pct: number; resets: string | null };
const TIMEOUT_MS = 30_000; // 額度查詢不含模型推論，逾此視為 CLI 卡住

// quotaClaude：print 模式跑內建 /usage；num_turns 非 0 表示被當 prompt 送進模型，回覆是模型編的、不可採信
function quotaClaude(): Win[] | null {
  const argv = cliArgv("claude", ["-p", "--output-format", "json", "/usage"]);
  if (!argv) return null;
  const r = Bun.spawnSync(argv, { stdin: "ignore", stderr: "ignore", timeout: TIMEOUT_MS });
  if (r.exitCode !== 0) return null;
  let q: any;
  try { q = JSON.parse(r.stdout.toString()); } catch { return null; }
  if (q?.is_error !== false || q?.num_turns !== 0 || typeof q.result !== "string") return null;
  // 報告行形如「Current session: 23% used · resets Sep 1, 7:49pm (Asia/Taipei)」，整行錨定以免誤抓其他百分比
  const out: Win[] = [];
  for (const line of q.result.split("\n")) {
    const m = line.match(/^([^:]+):\s+([0-9]{1,3})% used(\s+·\s+resets\s+(.+))?$/);
    if (m && Number(m[2]) <= 100) out.push({ window: m[1], remain_pct: 100 - Number(m[2]), resets: m[4] ?? null });
  }
  return out.length ? out : null;
}

// localStamp：epoch 秒轉為本地時間「YYYY-MM-DD HH:MM +0800」
function localStamp(sec: number): string {
  const d = new Date(sec * 1000), p = (n: number) => String(Math.abs(n)).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} ${off < 0 ? "-" : "+"}${p(Math.trunc(off / 60))}${p(off % 60)}`;
}

// quotaCodex：app-server 的 JSON-RPC account/rateLimits/read；stdin 保持開啟到收到回應，收到即關閉讓 server 自行結束
async function quotaCodex(): Promise<Win[] | null> {
  const argv = cliArgv("codex", ["app-server"]);
  if (!argv) return null;
  const proc = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  // 逾時從查詢開始算：先 SIGTERM，5 秒後仍在就 SIGKILL，確保讀取迴圈一定會因 stdout 關閉而結束
  const timer = setTimeout(() => proc.kill(), TIMEOUT_MS);
  const killer = setTimeout(() => proc.kill("SIGKILL"), TIMEOUT_MS + 5_000);
  let resp: any = null;
  try {
    proc.stdin.write([
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"mh_telegram_ai_team","title":"mh-telegram-ai-team","version":"1"}}}',
      '{"jsonrpc":"2.0","method":"initialized","params":{}}',
      '{"jsonrpc":"2.0","id":2,"method":"account/rateLimits/read","params":{}}',
    ].join("\n") + "\n");
    proc.stdin.flush();
    // 以 JSON 的 id 認回應（通知不帶 id）
    let buf = "";
    const dec = new TextDecoder();
    outer: for await (const chunk of proc.stdout) {
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try { const j = JSON.parse(line); if (j && typeof j === "object" && j.id === 2) { resp = j; break outer; } } catch {}
      }
    }
  } catch {}
  try { proc.stdin.end(); } catch {}
  const grace = setTimeout(() => proc.kill("SIGKILL"), 5_000);
  await proc.exited;
  clearTimeout(timer); clearTimeout(killer); clearTimeout(grace);
  // usedPercent 驗 0–100 再換算；windowDurationMins 300／10080 即 5 小時窗／7 天窗，resetsAt 為 epoch 秒
  const names: Record<string, string> = { "300": "5h", "10080": "7d" };
  const out: Win[] = [];
  for (const w of [resp?.result?.rateLimits?.primary, resp?.result?.rateLimits?.secondary]) {
    if (!w || typeof w.usedPercent !== "number" || w.usedPercent < 0 || w.usedPercent > 100) continue;
    out.push({
      window: names[String(w.windowDurationMins)] ?? `${w.windowDurationMins}m`,
      remain_pct: Math.round(100 - w.usedPercent),
      resets: w.resetsAt ? localStamp(w.resetsAt) : null,
    });
  }
  return out.length ? out : null;
}

// quota：逐支查詢，未安裝或失敗記 null 並以 warn 警告（預設 stderr），不中斷其餘
export async function quota(targets: ("claude" | "codex")[], warn: (m: string) => void = console.error): Promise<Record<string, Win[] | null>> {
  const result: Record<string, Win[] | null> = {};
  for (const ai of targets) {
    let w: Win[] | null = null;
    if (!Bun.which(ai)) warn(`[warn] ${ai} CLI 不在 PATH，略過`);
    else if (!(w = ai === "claude" ? quotaClaude() : await quotaCodex())) warn(`[warn] ${ai} 額度查詢失敗`);
    result[ai] = w;
  }
  return result;
}

if (import.meta.main) {
  // 參數：--json 與 AI 名稱可任意順序；同名只查一次
  let json = false;
  const targets: ("claude" | "codex")[] = [];
  for (const a of process.argv.slice(2)) {
    if (a === "--json") json = true;
    else if (a === "-h" || a === "--help") { console.log(usageOf(import.meta.path)); process.exit(0); }
    else if (a === "claude" || a === "codex") { if (!targets.includes(a)) targets.push(a); }
    else { console.error(`未知參數：${a}`); console.error(usageOf(import.meta.path)); process.exit(2); }
  }
  const r = await quota(targets.length ? targets : ["claude", "codex"]);
  if (json) console.log(JSON.stringify(r));
  else for (const [ai, ws] of Object.entries(r)) {
    if (!ws) console.log(`${ai} 查不到`);
    else for (const w of ws) console.log(`${ai} ${w.window}：剩 ${w.remain_pct}%${w.resets ? `（重置 ${w.resets}）` : ""}`);
  }
  process.exit(Object.values(r).some(v => v) ? 0 : 1);
}
