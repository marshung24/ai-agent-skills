// 補強強化版 telegram plugin 的 server.ts：MCP 連線關閉（stdin EOF）時自行結束
//
// 使用情境：強化版只處理 SIGINT／SIGTERM，Claude Code 結束 session 或 /mcp 重連時只結束直接子程序，
//           server.ts 會成為孤兒繼續輪詢並佔住鎖，下一個 session 的 server 只能當 secondary、收不到訊息。
//           官方 plugin 更新或重跑強化版安裝會蓋掉本補丁，check-setup 會提示重跑
// 輸出：一行狀態；--apply 另回報是否改寫
// 結束碼：--check 時已補強為 0、未補強為 1；--apply 成功（含原本已補強）為 0；找不到檔案或錨點不符為 3；參數錯誤為 2
// 改寫後須重開接 Telegram 的 session 才生效
//
// 用法：bun patch-stdin-exit.ts [--check | --apply] [--file <server.ts>]
//   --check      只判定是否已補強（預設）
//   --apply      補上 stdin EOF 結束處理，原檔備份為 server.ts.bak-stdin-exit
//   --file <路徑>  指定 server.ts；預設為 cache 內版本號最大的官方 telegram plugin 目錄
//   -h, --help   顯示本說明
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { latestTelegramServer, parsePatchArgs, splitLines, usageOf } from "./im-lib.ts";

const MARK = "// mh-telegram-ai-team:patch stdin-exit v1";
const ANCHOR = "// Graceful shutdown — checkpoint and close the database.";
const SELF = import.meta.path;

const args = parsePatchArgs(process.argv.slice(2), usageOf(SELF));
const file = args.file ?? latestTelegramServer();
if (!existsSync(file)) { console.error(`找不到 server.ts：${file}`); process.exit(3); }

const text = readFileSync(file, "utf8");
const { lines, eol } = splitLines(text);

// 已補強：標記恰好一處
const marks = lines.filter(l => l.includes(MARK)).length;
if (marks === 1) { console.log(`已補強：${file}`); process.exit(0); }
if (marks > 1) { console.error(`補丁標記重複（${marks} 處），請人工檢查：${file}`); process.exit(3); }

// 錨點守門：關閉資料庫的 SIGINT／SIGTERM 區塊須恰好一處，否則上游已改寫，不盲改
if (lines.filter(l => l === ANCHOR).length !== 1) {
  console.error(`錨點與預期不符，可能是上游改版；請人工檢查：${file}`); process.exit(3);
}

if (args.mode === "check") {
  console.log(`未補強：${file}`);
  console.log(`改寫：bun ${SELF} --apply，再重開接 Telegram 的 session`);
  process.exit(1);
}

// 改寫：在錨點後的 SIGINT、SIGTERM 兩個處理區塊之後插入；process.exit 會觸發既有的 exit 處理並釋放鎖
const out: string[] = [];
let armed = false, closed = 0, done = false;
for (const l of lines) {
  out.push(l);
  if (l === ANCHOR) { armed = true; continue; }
  if (armed && l === "});" && ++closed === 2) {
    out.push("",
      `${MARK} — Claude Code 關閉 MCP 連線時 stdin 收到 EOF；不結束會成為孤兒（PPID 1）繼續輪詢並佔住鎖`,
      "let mhStdinExiting = false;",
      "const mhStdinExit = () => {",
      "  if (mhStdinExiting) return;",
      "  mhStdinExiting = true;",
      "  try { messageStore.close(); } catch {}",
      "  process.exit(0);",
      "};",
      'process.stdin.on("end", mhStdinExit);',
      'process.stdin.on("close", mhStdinExit);');
    armed = false; done = true;
  }
}

const backup = `${file}.bak-stdin-exit`;
copyFileSync(file, backup);
try {
  if (!done) throw new Error("no insertion point");
  writeFileSync(file, out.join(eol));
  if (splitLines(readFileSync(file, "utf8")).lines.filter(l => l.includes(MARK)).length !== 1) throw new Error("verify");
  console.log(`已改寫（備份：${backup}）；重開接 Telegram 的 session 後生效`);
} catch {
  console.error("改寫失敗，已還原備份");
  copyFileSync(backup, file);
  process.exit(3);
}
