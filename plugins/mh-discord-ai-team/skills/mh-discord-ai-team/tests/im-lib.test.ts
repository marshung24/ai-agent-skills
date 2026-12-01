// im-lib.ts 的平台無關判定：Windows 命令列解析、程序清單格式、入口定義；Windows 實機行為不在此驗
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdTokens, exeBase, npmShimTarget, IM_FN_PS, IM_FN_SH, isClaudeCli, mentionsClaude, parseProcs, splitLines, versionCompare } from "../scripts/im-lib.ts";

describe("命令列", () => {
  test("Windows 含空白的引號路徑拆成一個字", () => {
    expect(cmdTokens('"C:\\Program Files\\claude\\claude.exe" --channels plugin:x')).toEqual(["C:\\Program Files\\claude\\claude.exe", "--channels", "plugin:x"]);
  });
  test("執行檔名去路徑與副檔名", () => {
    expect(exeBase("C:\\Users\\a\\.local\\bin\\claude.exe")).toBe("claude");
    expect(exeBase("/usr/bin/node")).toBe("node");
  });
  test("claude 本體：原生、npm（node cli.js）、Windows exe", () => {
    expect(isClaudeCli("/usr/bin/claude --channels plugin:x")).toBe(true);
    expect(isClaudeCli("node /x/cli.js --channels plugin:x")).toBe(true);
    expect(isClaudeCli('"C:\\Program Files\\nodejs\\node.exe" C:\\npm\\cli.js --channels')).toBe(true);
    expect(isClaudeCli('"C:\\a b\\claude.exe" --channels plugin:x')).toBe(true);
    expect(isClaudeCli("bash -c claude --channels plugin:x")).toBe(false);
  });
  test("往上找 session 時接受由 shell 執行的 claude", () => {
    expect(mentionsClaude("bash /tmp/fake/claude")).toBe(true);
    expect(mentionsClaude("bun server.ts")).toBe(false);
  });
});

test("程序清單：CRLF、空命令列、非數字行", () => {
  expect(parseProcs("4 0 \r\n123 4 C:\\x\\bun.exe server.ts\r\nProcessId\r\n")).toEqual([
    { pid: 4, ppid: 0, cmd: "" }, { pid: 123, ppid: 4, cmd: "C:\\x\\bun.exe server.ts" },
  ]);
});

test("CRLF 檔案切行後寫回保留換行", () => {
  const { lines, eol } = splitLines("a\r\nb\r\n");
  expect(lines).toEqual(["a", "b", ""]);
  expect(lines.join(eol)).toBe("a\r\nb\r\n");
});

test("版本排序同 sort -V", () => {
  expect(["0.0.10", "0.0.7", "0.0.9"].sort(versionCompare)).toEqual(["0.0.7", "0.0.9", "0.0.10"]);
});

test("兩種 shell 的入口定義共用同一段 JS，且 JS 不含引號（PowerShell 5.1 會剝掉內嵌雙引號）", () => {
  const js = (x: string) => x.slice(x.indexOf("bun -e '") + 8, x.indexOf("' ", x.indexOf("bun -e '") + 8));
  expect(js(IM_FN_PS)).toBe(js(IM_FN_SH));
  expect(/['"]/.test(js(IM_FN_SH))).toBe(false);
});

test("入口 JS 還原參數：bash 原樣、PowerShell 版經 JSON＋base64（含引號、空白、&）", () => {
  const h = mkdtempSync(join(tmpdir(), "mh-entry-")), d = join(h, "x", "skills", "a-ai-team", "scripts");
  require("fs").mkdirSync(d, { recursive: true }); require("fs").mkdirSync(join(h, ".claude", "plugins"), { recursive: true });
  writeFileSync(join(h, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "a-ai-team@m": [{ installPath: join(h, "x") }] } }));
  writeFileSync(join(d, "launch.ts"), "console.log(JSON.stringify(process.argv.slice(2)))");
  const js = IM_FN_SH.slice(IM_FN_SH.indexOf("bun -e '") + 8, IM_FN_SH.indexOf("' --"));
  const args = ["--settings", '{"model":"sonnet"}', "a b&c"];
  const run = (a: string[]) => Bun.spawnSync([process.execPath, "-e", js, "--", ...a], { env: { ...process.env, HOME: h, USERPROFILE: h } }).stdout.toString().trim();
  expect(JSON.parse(run(args))).toEqual(args);
  expect(JSON.parse(run(["--mh-b64", Buffer.from(JSON.stringify(args)).toString("base64")]))).toEqual(args);
  expect(JSON.parse(run(["--mh-b64", Buffer.from(JSON.stringify("solo")).toString("base64")]))).toEqual(["solo"]);
});

test("npm 的 .cmd 入口解析出實際 JS，不經 cmd.exe（參數含 & 才不會被重新解讀）", () => {
  const d = mkdtempSync(join(tmpdir(), "mh-shim-"));
  const shim = join(d, "claude.cmd");
  writeFileSync(shim, '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
  expect(npmShimTarget(shim)).toBe(join(d, "node_modules/@anthropic-ai/claude-code/cli.js"));
  writeFileSync(shim, "@echo off\r\nsomething.exe %*\r\n");
  expect(npmShimTarget(shim)).toBeNull();
});

test("兩份 setup.md 的 claude-im 定義與程式的標準定義一致", () => {
  for (const p of ["mh-discord-ai-team", "mh-telegram-ai-team"]) {
    const doc = require("fs").readFileSync(join(import.meta.dir, "../../../..", p, "skills", p, "references", "setup.md"), "utf8");
    expect(doc).toContain(IM_FN_SH);
    expect(doc).toContain(IM_FN_PS);
  }
});
