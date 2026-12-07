// create-topic.ts 離線測試：假 Bot API 驗參數、授權、權限、失敗分流與 token 不外洩；隔離 HOME
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "scripts", "create-topic.ts");
const TOKEN = "123456:SECRET-TOKEN-VALUE";
const GROUP = "-1001";
const H = mkdtempSync(join(tmpdir(), "ct-"));
const CH = join(H, ".claude", "channels", "telegram");
mkdirSync(CH, { recursive: true });

type Reply = { status?: number; body?: unknown };
let replies: Record<string, Reply> = {};
let calls: { method: string; body: any }[] = [];
const ADMIN = { status: "administrator", can_manage_topics: true, can_manage_chat: true, can_be_edited: false };

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const method = new URL(req.url).pathname.split("/").pop()!;
    calls.push({ method, body: await req.json() });
    const r = replies[method] ?? { body: { ok: false, description: "unexpected" } };
    return Response.json(r.body, { status: r.status ?? 200 });
  },
});
const API = `http://127.0.0.1:${server.port}`;
afterAll(() => { server.stop(true); rmSync(H, { recursive: true, force: true }); });

function setup({ token = true, groups = { [GROUP]: {} } as Record<string, unknown> } = {}) {
  writeFileSync(join(CH, ".env"), token ? `TELEGRAM_BOT_TOKEN=${TOKEN}\n` : "");
  writeFileSync(join(CH, "access.json"), JSON.stringify({ groups }));
}
// 假 API 與受測程序同在本程序的事件迴圈，須非同步等子程序，否則互相卡住
async function run(...args: string[]) { return runAt(API, ...args); }
async function runAt(api: string, ...args: string[]) {
  const env: Record<string, string> = { ...process.env as Record<string, string>, HOME: H, USERPROFILE: H, MH_TG_API_BASE: api };
  delete env.TELEGRAM_BOT_TOKEN;
  const p = Bun.spawn([process.execPath, SCRIPT, ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: out.trim(), err };
}
beforeEach(() => { calls = []; replies = {}; setup(); });

describe("create-topic", async () => {
  test("成功：查權限後建立，印話題 ID", async () => {
    replies = { getChatMember: { body: { ok: true, result: ADMIN } }, createForumTopic: { body: { ok: true, result: { message_thread_id: 77, name: "x" } } } };
    const r = await run(GROUP, "💬【討論】目標");
    expect(r).toMatchObject({ code: 0, out: "77" });
    expect(calls.map(c => c.method)).toEqual(["getChatMember", "createForumTopic"]);
    expect(calls[0].body).toEqual({ chat_id: GROUP, user_id: 123456 });
    expect(calls[1].body).toEqual({ chat_id: GROUP, name: "💬【討論】目標" });
    expect(r.err).toBe("");
  });

  test("多出的管理權限只警告、照建", async () => {
    replies = { getChatMember: { body: { ok: true, result: { ...ADMIN, can_delete_messages: true, can_pin_messages: false } } }, createForumTopic: { body: { ok: true, result: { message_thread_id: 5 } } } };
    const r = await run(GROUP, "t");
    expect(r.code).toBe(0);
    expect(r.err).toContain("can_delete_messages");
    expect(r.err).not.toContain("can_pin_messages");
  });

  test("非管理員或缺 can_manage_topics：結束碼 1、不建立", async () => {
    for (const m of [{ status: "member" }, { ...ADMIN, can_manage_topics: false }]) {
      calls = []; replies = { getChatMember: { body: { ok: true, result: m } } };
      expect((await run(GROUP, "t")).code).toBe(1);
      expect(calls.map(c => c.method)).toEqual(["getChatMember"]);
    }
  });

  test("Telegram 拒絕：結束碼 1，錯誤不含 token", async () => {
    replies = { getChatMember: { body: { ok: true, result: ADMIN } }, createForumTopic: { status: 400, body: { ok: false, description: `bad ${TOKEN}` } } };
    const r = await run(GROUP, "t");
    expect(r.code).toBe(1);
    expect(r.err).not.toContain("SECRET-TOKEN-VALUE");
  });

  test("建立時連線中斷：結束碼 4，要求不重試", async () => {
    // 另起一個收到建立請求就斷線的假 API，不影響共用的那一個
    const drop = Bun.serve({ port: 0, fetch(req) {
      if (req.url.endsWith("/getChatMember")) return Response.json({ ok: true, result: ADMIN });
      drop.stop(true); return new Promise<Response>(() => {});
    } });
    const r = await runAt(`http://127.0.0.1:${drop.port}`, GROUP, "t");
    expect(r.code).toBe(4);
    expect(r.err).toContain("請勿重試");
    expect(r.err).not.toContain("SECRET-TOKEN-VALUE");
  });

  test("建立回應讀不完整：結束碼 4，不當成拒絕", async () => {
    const bad = Bun.serve({ port: 0, fetch(req) {
      if (req.url.endsWith("/getChatMember")) return Response.json({ ok: true, result: ADMIN });
      return new Response('{"ok":true,"result":{"message_thr', { headers: { "content-type": "application/json" } });
    } });
    const r = await runAt(`http://127.0.0.1:${bad.port}`, GROUP, "t");
    bad.stop(true);
    expect(r.code).toBe(4);
  });

  test("缺 token 或群組未授權：結束碼 3、不連外", async () => {
    setup({ token: false });
    expect((await run(GROUP, "t")).code).toBe(3);
    setup({ groups: {} });
    expect((await run(GROUP, "t")).code).toBe(3);
    expect(calls).toEqual([]);
  });

  test("參數錯誤：結束碼 2、不連外", async () => {
    expect((await run(GROUP)).code).toBe(2);
    expect((await run("1001", "t")).code).toBe(2);
    expect((await run(GROUP, "")).code).toBe(2);
    expect((await run(GROUP, "字".repeat(129))).code).toBe(2);
    expect((await run(GROUP, "字".repeat(128), "x")).code).toBe(2);
    expect(calls).toEqual([]);
  });
});
