// chat-name.ts：名稱截斷，以及以假 Discord API 驗頻道、討論串、私訊、未授權與查無的輸出與結束碼；隔離 HOME
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { short } from "../scripts/chat-name.ts";

const SCRIPT = join(import.meta.dir, "..", "scripts", "chat-name.ts");
const CHANNELS: Record<string, any> = {
  "100": { type: 0, name: "general" },
  "101": { type: 11, name: "一二三四五六七八九十一二三四五六", parent_id: "100" },
  "200": { type: 0, name: "secret" },
  "201": { type: 11, name: "x", parent_id: "200" },
  "300": { type: 1 },
};

let home = "", hits = 0, server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      hits++;
      const id = new URL(req.url).pathname.split("/").pop()!;
      if (req.headers.get("authorization") !== "Bot T") return new Response("{}", { status: 401 });
      return CHANNELS[id] ? Response.json(CHANNELS[id]) : new Response("{}", { status: 404 });
    },
  });
  home = mkdtempSync(join(tmpdir(), "chat-name-"));
  const ch = join(home, ".claude", "channels", "discord");
  mkdirSync(ch, { recursive: true });
  writeFileSync(join(ch, ".env"), "DISCORD_BOT_TOKEN=T\n");
  writeFileSync(join(ch, "access.json"), JSON.stringify({ groups: { "100": {} } }));
  // 有請求紀錄的聊天室：討論串 101、私訊 300、查無 999，以及父頻道未授權的討論串 201
  for (const id of ["101", "201", "300", "999"]) mkdirSync(join(home, "sec", "data", "backlog", "requests", id), { recursive: true });
});
afterAll(() => { server.stop(true); rmSync(home, { recursive: true, force: true }); });

// 非同步啟動：假 API 在本程序內，同步等待會卡住它
async function run(...args: string[]) {
  const p = Bun.spawn(["bun", SCRIPT, ...args], {
    env: { PATH: process.env.PATH!, HOME: home, MH_IM_SECRETARY_DIR: join(home, "sec"), MH_DC_API_BASE: `http://localhost:${server.port}` },
    stdout: "pipe", stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: out.trim(), err };
}

describe("short", () => {
  test("15 字以內原樣、超過取前 13 字接「……」、控制字元換空白", () => {
    expect(short("一二三四五六七八九十一二三四五")).toBe("一二三四五六七八九十一二三四五");
    expect(short("一二三四五六七八九十一二三四五六")).toBe("一二三四五六七八九十一二三……");
    expect([...short("a".repeat(40))].length).toBe(15);
    expect(short("a\nb")).toBe("a b");
  });
});

describe("chat-name.ts", () => {
  test("已授權頻道、其下討論串、私訊", async () => {
    expect(await run("100")).toMatchObject({ code: 0, out: "general" });
    expect(await run("101")).toMatchObject({ code: 0, out: "general > 一二三四五六七八九十一二三……" });
    expect(await run("300")).toMatchObject({ code: 0, out: "私訊" });
  }, 20_000);
  test("未授權回 3、查無回 1、參數錯誤回 2，token 不輸出", async () => {
    hits = 0;
    expect((await run("200")).code).toBe(3);
    expect(hits).toBe(0);  // 未授權且無請求紀錄：不發任何請求
    expect((await run("201")).code).toBe(3);
    expect((await run("999")).code).toBe(1);
    expect((await run()).code).toBe(2);
    expect((await run("abc")).code).toBe(2);
    for (const id of ["100", "200", "999"]) { const r = await run(id); expect(r.out + r.err).not.toContain("Bot T"); }
  }, 30_000);
});
