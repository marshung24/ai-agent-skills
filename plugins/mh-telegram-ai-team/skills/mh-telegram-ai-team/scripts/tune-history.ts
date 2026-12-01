// 調整強化版 telegram plugin 的訊息歷史保存上限：改寫本機執行中的 server.ts 裡 prune() 的寫死數值
//
// 使用情境：歷史不夠回溯時放寬保存上限；官方 plugin 更新或重跑強化版安裝會蓋回原值，check-setup 會提示重跑
// 目標值：每聊天室（每 bot）保留 5000 則、140 天；資料庫超過 500MB 時每聊天室縮到 2000 則
// 輸出：每項一行 `<項目> 目前=<值> 目標=<值>`；--apply 另回報是否改寫
// 結束碼：--check 時全數符合為 0、有不符為 1；--apply 成功為 0；找不到檔案或樣式不符為 3；參數錯誤為 2
// 改寫後須重開接 Telegram 的 session 才生效
//
// 用法：bun tune-history.ts [--check | --apply] [--file <server.ts>]
//   --check      只比對目前值與目標值（預設）
//   --apply      改寫為目標值，原檔備份為 server.ts.bak-history
//   --file <路徑>  指定 server.ts；預設為 cache 內版本號最大的官方 telegram plugin 目錄
//   -h, --help   顯示本說明
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { latestTelegramServer, parsePatchArgs, usageOf } from "./im-lib.ts";

// 目標值：天數、每聊天室上限、資料庫門檻（MB）、超過門檻後的每聊天室上限
const WANT = { days: 140, keep: 5000, mb: 500, trim: 2000 };
const SELF = import.meta.path;
const RE = {
  days: /(Date\.now\(\) \/ 1000\) - )(\d+)( \* 86400)/g,
  mb: /(pageCount \* pageSize > )(\d+)( \* 1024 \* 1024)/g,
  count: /(m2\.date >= m\.date\) > )(\d+)/g,
};

const args = parsePatchArgs(process.argv.slice(2), usageOf(SELF));
const file = args.file ?? latestTelegramServer();
if (!existsSync(file)) { console.error(`找不到 server.ts：${file}`); process.exit(3); }

// 讀現值：prune() 內四個寫死數值；每聊天室上限出現兩次，第一次為一般上限、第二次為超過門檻後的上限
function readValues(text: string) {
  const days = [...text.matchAll(RE.days)].map(m => Number(m[2]));
  const mb = [...text.matchAll(RE.mb)].map(m => Number(m[2]));
  const counts = [...text.matchAll(RE.count)].map(m => Number(m[2]));
  // 樣式守門：每個數值須恰好找到一處（上限兩處），否則上游已改寫 prune()，不盲改
  if (days.length !== 1 || mb.length !== 1 || counts.length !== 2) return null;
  return { days: days[0], keep: counts[0], mb: mb[0], trim: counts[1] };
}

function report(v: typeof WANT) {
  console.log(`檔案：${file}`);
  console.log(`保存天數 目前=${v.days} 目標=${WANT.days}`);
  console.log(`每聊天室上限 目前=${v.keep} 目標=${WANT.keep}`);
  console.log(`資料庫門檻MB 目前=${v.mb} 目標=${WANT.mb}`);
  console.log(`超過門檻後上限 目前=${v.trim} 目標=${WANT.trim}`);
}
const matches = (v: typeof WANT) => v.days === WANT.days && v.keep === WANT.keep && v.mb === WANT.mb && v.trim === WANT.trim;

const text = readFileSync(file, "utf8");
const cur = readValues(text);
if (!cur) { console.error(`prune() 樣式與預期不符，可能是上游改版；請人工檢查：${file}`); process.exit(3); }

if (args.mode === "check") {
  report(cur);
  if (matches(cur)) { console.log("全數符合"); process.exit(0); }
  console.log(`不符；改寫：bun ${SELF} --apply，再重開接 Telegram 的 session`);
  process.exit(1);
}

// 改寫：已符合就不動；否則備份後逐項替換，兩處上限依出現順序分別替換
if (matches(cur)) { report(cur); console.log("已是目標值，未改寫"); process.exit(0); }
const backup = `${file}.bak-history`;
copyFileSync(file, backup);
let n = 0;
const next = text
  .replace(RE.days, `$1${WANT.days}$3`)
  .replace(RE.mb, `$1${WANT.mb}$3`)
  .replace(RE.count, (_m, a) => `${a}${++n === 1 ? WANT.keep : WANT.trim}`);
writeFileSync(file, next);
const after = readValues(readFileSync(file, "utf8"));
if (after) report(after);
if (after && matches(after)) { console.log(`已改寫（備份：${backup}）；重開接 Telegram 的 session 後生效`); process.exit(0); }
console.error("改寫後仍不符，已還原備份");
copyFileSync(backup, file);
process.exit(3);
