// 定時彙報 digest-watch.ts 與回覆存根 answer-log.ts：設定驗證、排定時刻、紀錄清理、候選挑選、hook 寫存根、watch 放行；全程用暫存祕書目錄
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 祕書目錄在 im-lib.ts 載入時就定案；與其他測試同程序時可能已指向真實目錄，故本檔一律在獨立程序重跑
const ISOLATED = process.env.DIGEST_TEST_ISOLATED === "1";
test.if(!ISOLATED)("在獨立程序執行本檔", () => {
  const r = Bun.spawnSync(["bun", "test", import.meta.path], { env: { ...process.env, DIGEST_TEST_ISOLATED: "1" } });
  if (r.exitCode !== 0) console.error(r.stderr.toString());
  expect(r.exitCode).toBe(0);
}, 400_000);

const SEC = mkdtempSync(join(tmpdir(), "digest-"));
process.env.MH_IM_SECRETARY_DIR = SEC;
const W = await import("../scripts/digest-watch.ts");
if (ISOLATED && W.DATA !== join(SEC, "data")) throw new Error("祕書目錄未隔離，停止測試");
const A = await import("../scripts/answer-log.ts");
const SCRIPTS = join(import.meta.dir, "..", "scripts");
const DATA = join(SEC, "data"), CONF = join(SEC, "configs", "digest.env");

const BASE = "DIGEST_DAYS=1-7\nDIGEST_HOURS=00:00-24:00\nDIGEST_TZ=Asia/Taipei\n";
const conf = (extra = "") => { mkdirSync(join(SEC, "configs"), { recursive: true }); writeFileSync(CONF, BASE + extra); return W.loadConf(CONF)!; };
const put = (rel: string, body: string) => { const f = join(DATA, rel); mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, body); return f; };
const request = (chat: string, msg: string, extra: string, platform = "discord") =>
  `| 欄位 | 值 |\n|---|---|\n| 平台 | ${platform} |\n| 請求方 | bob（42）（替誰轉問：無） |\n| 來源 | ${chat}／${msg} |\n${extra}`;

beforeEach(() => {
  if (!ISOLATED) return; rmSync(DATA, { recursive: true, force: true }); rmSync(join(SEC, "configs"), { recursive: true, force: true }); });

describe.if(ISOLATED)("設定", () => {
  test("整天寫 00:00-24:00；各用途未啟用不要求設定", () => {
    const c = conf();
    expect([c.from, c.to]).toEqual([0, 1440]);
    expect(W.KINDS.every(k => !c.groups[k].enabled && !c.groups[k].error)).toBe(true);
  });
  test("共用區不合法整個拒絕", () => {
    for (const bad of ["DIGEST_HOURS=18:00-08:00\nDIGEST_TZ=Asia/Taipei\n", "DIGEST_HOURS=08:00-18:00\nDIGEST_TZ=Mars/Base\n", "DIGEST_HOURS=08:00-18:00\n", "DIGEST_HOURS=08:00-18:00\nDIGEST_TZ=Asia/Taipei\nWATCHER_LOG=log/{date}/w.log\n"]) {
      mkdirSync(join(SEC, "configs"), { recursive: true }); writeFileSync(CONF, bad);
      expect(() => W.loadConf(CONF)).toThrow();
    }
  });
  test("某用途時刻不在時段內只停該用途", () => {
    mkdirSync(join(SEC, "configs"), { recursive: true });
    writeFileSync(CONF, "DIGEST_HOURS=08:00-18:00\nDIGEST_TZ=Asia/Taipei\nDIGEST_ENABLED=1\nDIGEST_AT=07:00\nAUDIT_ENABLED=1\nAUDIT_AT=09:00\n");
    const c = W.loadConf(CONF)!;
    expect(c.groups.requests.enabled).toBe(false);
    expect(c.groups.requests.error).toContain("DIGEST_HOURS");
    expect(c.groups.answers.enabled).toBe(true);
  });
  test("紀錄路徑相同時停用撞名的用途", () => {
    const c = conf("DIGEST_ENABLED=1\nDIGEST_AT=09:00\nDIGEST_LOG=log/watcher-{date}.log\n");
    expect(c.groups.requests.enabled).toBe(false);
  });
});

test.if(ISOLATED)("check-setup 用的狀態：未設定、不合法、已啟用、已停止", () => {
  expect(W.digestStatus(CONF)).toEqual([["INFO", "未設定（選用，見 setup.md〈定時彙報〉）"]]);
  mkdirSync(join(SEC, "configs"), { recursive: true }); writeFileSync(CONF, "DIGEST_HOURS=08:00-18:00\n");
  expect(W.digestStatus(CONF)[0][0]).toBe("WARN");
  conf("DIGEST_ENABLED=1\nDIGEST_AT=09:00\nAUDIT_ENABLED=1\n");
  put("backlog/.digest-seen.json", JSON.stringify({ stopped: { "requests:telegram": "同一批失敗 3 次" } }));
  const st = W.digestStatus(CONF);
  expect(st.map(x => x[0])).toEqual(["WARN", "INFO", "WARN"]);
  expect(st[2][1]).toContain("已不再自動恢復");  // 舊版字串格式視為已達上限
  expect(st[1][1]).toBe("已啟用：requests");
});

test.if(ISOLATED)("範本可直接載入且預設全關", () => {
  const c = W.loadConf(join(import.meta.dir, "..", "assets", "digest.env"))!;
  expect(W.KINDS.every(k => !c.groups[k].enabled && !c.groups[k].error)).toBe(true);
});

test.if(ISOLATED)("等級重評每週一次：TRUST_DAY 須在 DIGEST_DAYS 內、TRUST_AT 只能一個", () => {
  mkdirSync(join(SEC, "configs"), { recursive: true });
  writeFileSync(CONF, "DIGEST_DAYS=1-5\nDIGEST_HOURS=08:00-18:00\nDIGEST_TZ=Asia/Taipei\nTRUST_ENABLED=1\nTRUST_DAY=6\nTRUST_AT=09:00\n");
  expect(W.loadConf(CONF)!.groups.trust.error).toContain("DIGEST_DAYS");
  writeFileSync(CONF, "DIGEST_DAYS=1-5\nDIGEST_HOURS=08:00-18:00\nDIGEST_TZ=Asia/Taipei\nTRUST_ENABLED=1\nTRUST_DAY=1\nTRUST_AT=09:00,10:00\n");
  expect(W.loadConf(CONF)!.groups.trust.error).toContain("一個");
  writeFileSync(CONF, "DIGEST_DAYS=1-5\nDIGEST_HOURS=08:00-18:00\nDIGEST_TZ=Asia/Taipei\nTRUST_ENABLED=1\nTRUST_DAY=1\nTRUST_AT=09:00\n");
  const c = W.loadConf(CONF)!, g = c.groups.trust;
  expect([g.enabled, g.minEvidence]).toEqual([true, 20]);
  // 2026-12-02 週三 11:00 → 本週一 09:00；週一 08:00 → 上週一
  expect(W.latestSlot(c, g.at, Date.parse("2026-12-02T03:00:00Z"), g.days)).toBe("2026-11-30 09:00");
  expect(W.latestSlot(c, g.at, Date.parse("2026-11-30T00:00:00Z"), g.days)).toBe("2026-11-23 09:00");
});

describe.if(ISOLATED)("排定時刻", () => {
  // 2026-12-02 是星期三；Asia/Taipei＝UTC+8
  const at = (iso: string) => Date.parse(iso);
  test("取最近一個已過的時刻，錯過的合併成一次", () => {
    const c = conf();
    expect(W.latestSlot(c, [540, 840], at("2026-12-02T03:00:00Z"))).toBe("2026-12-02 09:00");  // 11:00
    expect(W.latestSlot(c, [540, 840], at("2026-12-02T08:00:00Z"))).toBe("2026-12-02 14:00");  // 16:00
    expect(W.latestSlot(c, [540, 840], at("2026-12-02T00:00:00Z"))).toBe("2026-12-01 14:00");  // 08:00 → 前一天
  });
  test("跳過不允許的星期", () => {
    mkdirSync(join(SEC, "configs"), { recursive: true }); writeFileSync(CONF, "DIGEST_DAYS=1-5\nDIGEST_HOURS=00:00-24:00\nDIGEST_TZ=Asia/Taipei\n");
    const c = W.loadConf(CONF)!;
    expect(W.latestSlot(c, [540], at("2026-12-07T00:00:00Z"))).toBe("2026-12-04 09:00");  // 週一 08:00 → 上週五
  });
});

test.if(ISOLATED)("紀錄清理只刪樣式相符且過期的一般檔", () => {
  const c = conf();
  const dir = join(DATA, "log");
  mkdirSync(dir, { recursive: true });
  for (const n of ["watcher-2026-10-01.log", "watcher-2026-12-01.log", "watcher-bad.log", "other-2026-10-01.log"]) writeFileSync(join(dir, n), "x");
  mkdirSync(join(dir, "watcher-2026-09-01.log"));
  symlinkSync(join(dir, "other-2026-10-01.log"), join(dir, "watcher-2026-09-02.log"));
  expect(W.cleanLogs(c, c.watcherLog, Date.parse("2026-12-02T00:00:00Z"))).toEqual(["watcher-2026-10-01.log"]);
  expect(readdirSync(dir).sort()).toEqual(["other-2026-10-01.log", "watcher-2026-09-01.log", "watcher-2026-09-02.log", "watcher-2026-12-01.log", "watcher-bad.log"]);
});

describe.if(ISOLATED)("候選", () => {
  test("請求：只取該平台未處理且未通知（含缺欄）", () => {
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    put("backlog/requests/1/b.md", request("1", "11", "| 狀態 | 未處理 |\n| 負責人彙報 | 2026-12-01 09:00 已通知：x |\n"));
    put("backlog/requests/1/c.md", request("1", "12", "| 狀態 | 承接 |\n"));
    put("backlog/requests/2/d.md", request("2", "13", "| 狀態 | 未處理 |\n| 負責人彙報 | 未通知 |\n", "telegram"));
    expect(W.candidates("requests", "discord").map(i => i.id)).toEqual(["discord:1:10"]);
    expect(W.candidates("requests", "telegram").map(i => i.id)).toEqual(["telegram:2:13"]);
    // 缺「平台」欄者不歸任何平台
    put("backlog/requests/3/e.md", "| 欄位 | 值 |\n|---|---|\n| 來源 | 3／14 |\n| 狀態 | 未處理 |\n");
    expect(W.requestRecords().some(r => r.id.endsWith(":3:14"))).toBe(false);
  });
  test("回答：未檢核與有問題但未通知", () => {
    const stub = (id: string, audit: object) => put(`answers/discord/5/${id}.json`, JSON.stringify({ chatId: "5", messageIds: [id], sentAt: `2026-12-01T0${id}:00:00Z`, audit }));
    stub("1", { status: "未檢核" }); stub("2", { status: "無問題" }); stub("3", { status: "有問題", notified: true }); stub("4", { status: "有問題" });
    expect(W.candidates("answers", "discord").map(i => i.id)).toEqual(["discord:5:1", "discord:5:4"]);
  });
  test("重評：有新證據的合作者，排除負責人與已重評者", () => {
    put("internal.md", "## 負責人\n\n| user ID | username | 暱稱 | Discord user ID | Discord username | Discord 私訊頻道 ID |\n|---|---|---|---|---|---|\n| 7 | @o | o | 99 | o | 500 |\n");
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 完成 |\n"));
    put("backlog/requests/1/b.md", request("1", "11", "| 狀態 | 完成 |\n").replace("bob（42）", "boss（99）"));
    expect(W.candidates("trust", "discord", {}, 1).map(i => i.id)).toEqual(["discord:42"]);
    expect(W.candidates("trust", "discord")).toEqual([]);  // 預設 20 筆門檻未達
    expect(W.candidates("trust", "discord", { people: { "discord:42": { at: Date.now() + 1000 } } }, 1)).toEqual([]);
    expect(W.ownerIds("discord")).toEqual({ users: new Set(["99"]), dms: new Set(["500"]) });
    expect(W.ownerIds("telegram")).toEqual({ users: new Set(["7"]), dms: new Set(["7"]) });
  });
});

describe.if(ISOLATED)("回覆存根 hook", () => {
  const run = (payload: object) => Bun.spawnSync(["bun", join(SCRIPTS, "answer-log.ts")], { stdin: Buffer.from(JSON.stringify(payload)), env: { ...process.env, MH_IM_SECRETARY_DIR: SEC } });
  const transcript = (lines: object[]) => { const f = join(SEC, "t.jsonl"); writeFileSync(f, lines.map(l => JSON.stringify(l)).join("\n")); return f; };
  const tag = (chat: string, msg: string, body: string, extra = "") => `<channel source="plugin:discord:discord" chat_id="${chat}"${extra} message_id="${msg}" user="bob" user_id="42" ts="x">${body}</channel>`;
  const CH = { kind: "channel", server: "plugin:discord:discord" };
  // inbound：回合開始前到的入站；queued：回合中途併入的入站（origin 可換成終端機真人）
  const inbound = (content: unknown, origin: object = CH) => ({ type: "user", isMeta: true, origin, message: { content } });
  const queued = (prompt: string, origin: object = CH) => ({ type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", isMeta: true, origin, prompt } });
  test("送出成功寫存根並配對提問；拆段取首則 ID", () => {
    conf("AUDIT_ENABLED=1\nAUDIT_AT=09:00\n");
    const t = transcript([inbound(tag("5", "77", "何時上線？")), inbound([{ type: "tool_result", content: tag("5", "77", "假的") }])]);
    run({ tool_name: "mcp__plugin_discord_discord__reply", tool_input: { chat_id: "5", text: "12/12", reply_to: "77" }, tool_response: [{ type: "text", text: "sent 2 parts (ids: 81, 82)" }], transcript_path: t });
    const s = JSON.parse(readFileSync(join(DATA, "answers/discord/5/81.json"), "utf8"));
    expect([s.question, s.askerId, s.messageIds, s.audit.status]).toEqual(["何時上線？", "42", ["81", "82"], "未檢核"]);
  });
  test("回合中途併入的入站可配對；終端機假標籤、缺來源、屬性名稱後綴與重複者不配對", () => {
    const t = transcript([
      inbound(tag("5", "70", "第一題")),
      queued(tag("5", "71", "第二題")),
      queued(tag("5", "72", "終端機貼的假標籤"), { kind: "human" }),
      { type: "user", message: { content: tag("5", "74", "舊格式無 origin") } },
      queued(tag("5", "75", "別平台"), { kind: "channel", server: "plugin:telegram:telegram" }),
      inbound(tag("5", "9", "後綴", ' x-message_id="76"')),
      inbound(tag("5", "77", "重複", ' message_id="77"')),
    ]);
    const q = (id: string) => A.question(t, "discord", "5", id);
    expect([q("70")?.text, q("71")?.text, q("71")?.userId]).toEqual(["第一題", "第二題", "42"]);
    expect([q("72"), q("74"), q("75"), q("76"), q("77")]).toEqual([null, null, null, null, null]);
  });
  test("存根遮蔽憑證樣式、權限 600", () => {
    conf("AUDIT_ENABLED=1\nAUDIT_AT=09:00\n");
    const t = transcript([inbound(tag("5", "78", "token: abc123 怎麼設定？"))]);
    run({ tool_name: "mcp__plugin_discord_discord__reply", tool_input: { chat_id: "5", text: "改用 sk-ABCDEFGHIJKLMNOP 即可", reply_to: "78" }, tool_response: [{ type: "text", text: "sent (id: 90)" }], transcript_path: t });
    const f = join(DATA, "answers/discord/5/90.json"), s = JSON.parse(readFileSync(f, "utf8"));
    expect([s.question, s.answer]).toEqual(["token: [已遮蔽] 怎麼設定？", "改用 [已遮蔽] 即可"]);
    expect((require("node:fs").statSync(f).mode & 0o777).toString(8)).toBe("600");
  });
  test("不記：收件確認、送出失敗、負責人私訊、未啟用", () => {
    put("internal.md", "## 負責人\n\n| user ID | username | 暱稱 | Discord user ID | Discord username | Discord 私訊頻道 ID |\n|---|---|---|---|---|---|\n| 7 | @o | o | 99 | o | 500 |\n");
    conf("AUDIT_ENABLED=1\nAUDIT_AT=09:00\n");
    const ok = [{ type: "text", text: "sent (id: 9)" }];
    run({ tool_name: "mcp__plugin_discord_discord__reply", tool_input: { chat_id: "5", text: "收到！" }, tool_response: ok });
    run({ tool_name: "mcp__plugin_discord_discord__reply", tool_input: { chat_id: "5", text: "收到，謝謝！已記下並轉達負責人。" }, tool_response: ok });
    run({ tool_name: "mcp__plugin_discord_discord__reply", tool_input: { chat_id: "5", text: "收到，謝謝！會轉達負責人。" }, tool_response: ok });
    run({ tool_name: "mcp__plugin_discord_discord__reply", tool_input: { chat_id: "5", text: "收到，謝謝！" }, tool_response: ok });
    run({ tool_name: "mcp__plugin_discord_discord__reply", tool_input: { chat_id: "5", text: "hi" }, tool_response: [{ type: "text", text: "error" }] });
    run({ tool_name: "mcp__plugin_discord_discord__reply", tool_input: { chat_id: "500", text: "hi" }, tool_response: ok });
    expect(existsSync(join(DATA, "answers"))).toBe(false);
    conf();
    run({ tool_name: "mcp__plugin_discord_discord__reply", tool_input: { chat_id: "5", text: "hi" }, tool_response: ok });
    expect(existsSync(join(DATA, "answers"))).toBe(false);
  });
});

describe.if(ISOLATED)("watch", () => {
  const watch = (platforms = "discord,telegram", timeout = 20_000) => Bun.spawnSync(["bun", join(SCRIPTS, "digest-watch.ts"), "--watch", "--platforms", platforms], { env: { ...process.env, MH_IM_SECRETARY_DIR: SEC }, timeout });
  const spawnWatch = () => Bun.spawn(["bun", join(SCRIPTS, "digest-watch.ts"), "--watch", "--platforms", "discord"], { env: { ...process.env, MH_IM_SECRETARY_DIR: SEC }, stdout: "pipe", stderr: "pipe" });
  const wlogText = () => readFileSync(join(DATA, "log", readdirSync(join(DATA, "log")).find(n => n.startsWith("watcher-"))!), "utf8");
  test("執行中改設定：下一輪重載並依新設定放行", async () => {
    conf("TRUST_ENABLED=1\nTRUST_DAY=1\nTRUST_AT=00:00\n");
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    const p = spawnWatch();
    await Bun.sleep(3000);
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\n");
    expect(await p.exited).toBe(0);
    expect(await new Response(p.stdout).text()).toContain("kind=requests platform=discord");
    expect(wlogText()).toContain("設定已重載");
  }, 90_000);
  test("執行中三種用途全關：下一輪以結束碼 2 結束；共用區改壞則沿用上一份", async () => {
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\n");
    const p = spawnWatch();
    await Bun.sleep(3000);
    writeFileSync(CONF, "DIGEST_TZ=\nDIGEST_ENABLED=1\n");
    await Bun.sleep(60_000);
    expect(wlogText()).toContain("設定無效，沿用上一份");
    conf("");
    expect(await p.exited).toBe(2);
    expect(wlogText()).toContain("三種用途皆未啟用，結束");
  }, 150_000);
  test("--configured：設定檔存在即 0，不存在 1", () => {
    const run = () => Bun.spawnSync(["bun", join(SCRIPTS, "digest-watch.ts"), "--configured"], { env: { ...process.env, MH_IM_SECRETARY_DIR: SEC } }).exitCode;
    conf("");
    expect(run()).toBe(0);
    rmSync(CONF);
    expect(run()).toBe(1);
  });
  test("到期放行一平台一批、寫運作紀錄；同時刻另一平台下次立即放行", () => {
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\n");
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    put("backlog/requests/2/b.md", request("2", "11", "| 狀態 | 未處理 |\n", "telegram"));
    const r1 = watch();
    expect(r1.exitCode).toBe(0);
    expect(r1.stdout.toString()).toContain("kind=requests platform=discord items=1");
    rmSync(join(DATA, "backlog/.digest-batch.discord.json"));
    expect(watch().stdout.toString()).toContain("platform=telegram items=1");
    const log = readdirSync(join(DATA, "log")).find(n => n.startsWith("watcher-"))!;
    expect(readFileSync(join(DATA, "log", log), "utf8")).toContain("放行 requests:telegram");
  });
  test("未接上的平台不處理；失敗達上限只停該用途該平台", () => {
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\n");
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    put("backlog/.digest-batch.telegram.json", JSON.stringify({ batchId: "x", kind: "requests", platform: "telegram", attempts: 3, items: [] }));
    const r = watch("discord,telegram");
    expect(r.stdout.toString()).toContain("platform=discord");
    const seen = JSON.parse(readFileSync(join(DATA, "backlog/.digest-seen.json"), "utf8"));
    expect([seen.stopped["requests:telegram"].reason, seen.fails["requests:telegram"]]).toEqual(["同一批失敗 3 次", 1]);
  });
  test("自動恢復：新時刻且未達上限才恢復；達上限只能 --resume；--complete 歸零", () => {
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\n");
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    const seenF = "backlog/.digest-seen.json";
    // 停在舊時刻、次數 1 → 自動恢復並放行
    put(seenF, JSON.stringify({ stopped: { "requests:discord": { reason: "x", slot: "2000-01-01 00:00" } }, fails: { "requests:discord": 1 } }));
    expect(watch("discord").stdout.toString()).toContain("platform=discord");
    const s1 = JSON.parse(readFileSync(join(DATA, seenF), "utf8"));
    expect([s1.stopped["requests:discord"], s1.fails["requests:discord"]]).toEqual([undefined, 1]);
    // --complete 核對批次 ID 後歸零並刪批次檔
    const b = JSON.parse(readFileSync(join(DATA, "backlog/.digest-batch.discord.json"), "utf8"));
    const env = { ...process.env, MH_IM_SECRETARY_DIR: SEC };
    expect(Bun.spawnSync(["bun", join(SCRIPTS, "digest-watch.ts"), "--complete", "discord", "wrong"], { env }).exitCode).toBe(2);
    expect(Bun.spawnSync(["bun", join(SCRIPTS, "digest-watch.ts"), "--complete", "discord", b.batchId], { env }).exitCode).toBe(0);
    expect(existsSync(join(DATA, "backlog/.digest-batch.discord.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(DATA, seenF), "utf8")).fails["requests:discord"]).toBeUndefined();
    // 已達上限：不自動恢復，只列狀態
    put(seenF, JSON.stringify({ stopped: { "requests:discord": { reason: "x", slot: "2000-01-01 00:00" } }, fails: { "requests:discord": 3 } }));
    expect(watch("discord", 3_000).exitCode).not.toBe(0);  // 無可放行，跑到逾時被終止
    expect(W.stopInfo(JSON.parse(readFileSync(join(DATA, seenF), "utf8")), "requests:discord")!.auto).toBe(false);
    // --resume 連同該鍵 lastRun 清除，立即重新放行
    put(seenF, JSON.stringify({ lastRun: { "requests:discord": "2999-01-01 00:00" }, stopped: { "requests:discord": { reason: "x", slot: "2999-01-01 00:00" } }, fails: { "requests:discord": 3 } }));
    expect(Bun.spawnSync(["bun", join(SCRIPTS, "digest-watch.ts"), "--resume"], { env }).exitCode).toBe(0);
    rmSync(join(DATA, "backlog/.digest-batch.discord.json"), { force: true });
    expect(watch("discord").stdout.toString()).toContain("platform=discord");
  }, 30_000);
  test("交出中不重交、逾時算一次失敗；--fail 加次數並記錄；--defer 只解除交出", () => {
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\n");
    const env = { ...process.env, MH_IM_SECRETARY_DIR: SEC }, cli = (...a: string[]) => Bun.spawnSync(["bun", join(SCRIPTS, "digest-watch.ts"), ...a], { env });
    const bf = "backlog/.digest-batch.telegram.json", read = () => JSON.parse(readFileSync(join(DATA, bf), "utf8"));
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    // telegram 剛交出：不重交，discord 照常放行
    put(bf, JSON.stringify({ batchId: "t1", kind: "requests", platform: "telegram", attempts: 0, emittedAt: Date.now(), items: [] }));
    expect(watch().stdout.toString()).toContain("platform=discord");
    // 交出逾時：attempts 加 1、解除交出
    put(bf, JSON.stringify({ batchId: "t1", kind: "requests", platform: "telegram", attempts: 0, emittedAt: Date.now() - 31 * 60_000, items: [] }));
    rmSync(join(DATA, "backlog/.digest-batch.discord.json"));
    watch("telegram", 3_000);
    expect([read().attempts, read().emittedAt]).toEqual([1, undefined]);
    // --fail、--defer 核對批次 ID
    put(bf, JSON.stringify({ batchId: "t1", kind: "requests", platform: "telegram", attempts: 0, emittedAt: 1, items: [] }));
    expect(cli("--fail", "telegram", "bad", "x").exitCode).toBe(2);
    expect(cli("--fail", "telegram", "t1", "缺收件人").exitCode).toBe(0);
    expect([read().attempts, read().emittedAt]).toEqual([1, undefined]);
    const log = readdirSync(join(DATA, "log")).find(n => n.startsWith("digest-"))!;
    expect(readFileSync(join(DATA, "log", log), "utf8")).toContain("send failed batch=t1 attempts=1: 缺收件人");
    put(bf, JSON.stringify({ batchId: "t1", kind: "requests", platform: "telegram", attempts: 1, emittedAt: 1, items: [] }));
    expect(cli("--defer", "telegram", "t1").exitCode).toBe(0);
    expect([read().attempts, read().emittedAt]).toEqual([1, undefined]);
  }, 30_000);
  test("Stop hook：已啟用且 watcher 不在才擋；續跑回合、未啟用、watcher 在跑都放行", () => {
    const hook = (input: object) => Bun.spawnSync(["bun", join(SCRIPTS, "digest-watch.ts"), "--stop-hook", "--platforms", "discord"], { stdin: Buffer.from(JSON.stringify(input)), env: { ...process.env, MH_IM_SECRETARY_DIR: SEC } });
    expect(hook({}).stdout.toString()).toBe("");  // 未設定
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\n");
    const r = hook({});
    expect([r.exitCode, JSON.parse(r.stdout.toString()).decision]).toEqual([0, "block"]);
    expect(JSON.parse(r.stdout.toString()).reason).toContain("--watch --platforms discord");
    expect(hook({ stop_hook_active: true }).stdout.toString()).toBe("");
    const { procStart } = require("../scripts/im-lib.ts");
    put("backlog/.digest-watch.lock", JSON.stringify({ pid: process.pid, start: procStart(process.pid), beat: Date.now() }));
    expect(hook({}).stdout.toString()).toBe("");
    // 心跳逾時（程序在但卡死）視為不在，照樣擋
    put("backlog/.digest-watch.lock", JSON.stringify({ pid: process.pid, start: procStart(process.pid), beat: Date.now() - 200_000 }));
    expect(JSON.parse(hook({}).stdout.toString()).decision).toBe("block");
    mkdirSync(join(SEC, "configs"), { recursive: true }); writeFileSync(CONF, "DIGEST_HOURS=bad\n");
    rmSync(join(DATA, "backlog/.digest-watch.lock"));
    expect([hook({}).exitCode, hook({}).stdout.toString()]).toEqual([0, ""]);  // 設定無效不擋
  });
  test("心跳：卡死的舊 watcher 被結束並接手；心跳正常的不接手", async () => {
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\n");
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    const { alive, procStart } = require("../scripts/im-lib.ts");
    // 舊 watcher 以孤兒程序模擬（父 shell 立即結束，由 init 回收），免成為測試程序的殭屍而一直「存活」
    const old = { pid: Number(Bun.spawnSync(["sh", "-c", "sleep 30 >/dev/null 2>&1 & echo $!"]).stdout.toString().trim()) };
    const lockF = "backlog/.digest-watch.lock";
    put(lockF, JSON.stringify({ pid: old.pid, start: procStart(old.pid), beat: Date.now() }));
    expect(watch("discord", 5_000).exitCode).toBe(3);  // 心跳正常：已有 watcher
    put(lockF, JSON.stringify({ pid: old.pid, start: procStart(old.pid), beat: Date.now() - 200_000 }));
    expect(watch("discord").stdout.toString()).toContain("platform=discord");
    expect(alive(old.pid)).toBe(false);
  }, 30_000);
  test("停用用途的未完成批次丟棄不交回；回答檢核停用時未檢核存根逾期也清", () => {
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\nAUDIT_STUB_KEEP_DAYS=1\n");
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    put("backlog/.digest-batch.discord.json", JSON.stringify({ batchId: "a1", kind: "answers", platform: "discord", attempts: 0, items: [{ id: "x" }] }));
    put("answers/telegram/5/1.json", JSON.stringify({ chatId: "5", messageIds: ["1"], sentAt: "2020-01-01T00:00:00Z", audit: { status: "未檢核" } }));
    const out = watch("discord").stdout.toString();
    expect(out).toContain("kind=requests platform=discord");
    expect(existsSync(join(DATA, "answers/telegram/5/1.json"))).toBe(false);  // 未接上的平台也清
  });
  test("回答檢核設定不合法時，未通知的有問題存根逾期仍保留", () => {
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\nAUDIT_ENABLED=1\nAUDIT_AT=bad\nAUDIT_STUB_KEEP_DAYS=1\n");
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    put("answers/discord/5/1.json", JSON.stringify({ chatId: "5", messageIds: ["1"], sentAt: "2020-01-01T00:00:00Z", audit: { status: "有問題" } }));
    watch("discord");
    expect(existsSync(join(DATA, "answers/discord/5/1.json"))).toBe(true);
  });
  test("一平台在等重試不擋另一平台；清理保留未通知的有問題存根", () => {
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\nAUDIT_ENABLED=1\nAUDIT_AT=00:00\nAUDIT_STUB_KEEP_DAYS=1\n");
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    put("backlog/.digest-batch.telegram.json", JSON.stringify({ batchId: "x", kind: "requests", platform: "telegram", attempts: 1, items: [] }));
    const old = "2020-01-01T00:00:00Z";
    put("answers/discord/5/1.json", JSON.stringify({ chatId: "5", messageIds: ["1"], sentAt: old, audit: { status: "有問題" } }));
    put("answers/discord/5/2.json", JSON.stringify({ chatId: "5", messageIds: ["2"], sentAt: old, audit: { status: "無問題" } }));
    expect(watch().stdout.toString()).toContain("platform=discord");
    expect(readdirSync(join(DATA, "answers/discord/5"))).toEqual(["1.json"]);
  });
  test("--log 寫入該用途紀錄；--prompt 附積壓摘要", () => {
    conf("DIGEST_ENABLED=1\nDIGEST_AT=00:00\n");
    put("backlog/requests/1/a.md", request("1", "10", "| 狀態 | 未處理 |\n"));
    Bun.spawnSync(["bun", join(SCRIPTS, "digest-watch.ts"), "--log", "requests", "sent id=1 batch=x"], { stdin: Buffer.from("【請求彙報】…"), env: { ...process.env, MH_IM_SECRETARY_DIR: SEC } });
    const log = readdirSync(join(DATA, "log")).find(n => n.startsWith("digest-"))!;
    expect(readFileSync(join(DATA, "log", log), "utf8")).toMatch(/^\d\d:\d\d:\d\d claude sent id=1 batch=x\n【請求彙報】…\n$/);
    const p = Bun.spawnSync(["bun", join(SCRIPTS, "digest-watch.ts"), "--prompt", "--platforms", "telegram"], { env: { ...process.env, MH_IM_SECRETARY_DIR: SEC } }).stdout.toString();
    expect(p).toContain("--watch --platforms telegram");
    expect(p).toContain("discord：未通知請求 1、本次未接上，不處理");
  });
});
