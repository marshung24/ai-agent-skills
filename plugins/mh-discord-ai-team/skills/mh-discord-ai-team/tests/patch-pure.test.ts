// 補丁純函式測試（TC19、TC20）：從補強後的副本抽出標記之間的程式執行
import { expect, test } from 'bun:test'
import { execFileSync } from 'child_process'
import { cpSync, mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
const SRC = join(execFileSync(join(import.meta.dir, 'plugin-dir.sh'), { encoding: 'utf8' }).trim(), 'server.ts')
const S = join(import.meta.dir, '../scripts/patch-bridge.ts')
const f = join(mkdtempSync(join(tmpdir(), 'mh-')), 'server.ts'); cpSync(SRC, f)
execFileSync(process.execPath, [S, '--apply', '--file', f])
const t = readFileSync(f, 'utf8')
const pure = t.slice(t.indexOf('// mh-discord-ai-team:pure begin'), t.indexOf('// mh-discord-ai-team:pure end'))
const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(pure)
const { mhAcceptAuthor, mhOverLimit, mhCanApprove } = new Function(js + '\nreturn { mhAcceptAuthor, mhOverLimit, mhCanApprove }')()
const base = { authorId: '2', isBot: true, isWebhook: false, isDM: false, content: 'hi', mentionsSelf: false, selfId: '1', patterns: ['\\B@all\\b'] }
const acc = (o: object) => mhAcceptAuthor({ ...base, ...o })
test('P1 自己／webhook', () => {
  expect(acc({ authorId: '1', content: '<@1>', mentionsSelf: true })).toBe(false)
  expect(acc({ isWebhook: true, content: '<@1>', mentionsSelf: true })).toBe(false)
  expect(acc({ isWebhook: true, isBot: false })).toBe(false)
})
test('P1 真人', () => { expect(acc({ isBot: false })).toBe(true); expect(acc({ isBot: false, isDM: true, selfId: undefined })).toBe(true) })
test('P1 bot 拒收', () => {
  expect(acc({ isDM: true, content: '<@1>', mentionsSelf: true })).toBe(false)
  expect(acc({ selfId: undefined, content: '@all' })).toBe(false)
  expect(acc({ mentionsSelf: true })).toBe(false)                         // 僅回覆提及
  expect(acc({ content: '`<@1>`', mentionsSelf: false })).toBe(false)     // 程式碼區塊
  expect(acc({ content: '@everyone' })).toBe(false)
  expect(acc({ content: '<@12> hi', mentionsSelf: true })).toBe(false)    // 前綴相同的他人 ID
  expect(acc({ content: 'hi', patterns: ['('] })).toBe(false)             // 無效樣式不拋錯
})
test('P1 bot 放行', () => {
  expect(acc({ content: 'x <@1> y', mentionsSelf: true })).toBe(true)
  expect(acc({ content: '<@!1>', mentionsSelf: true })).toBe(true)
  expect(acc({ content: '@all 【徵詢】' })).toBe(true)
  expect(acc({ content: '@all', patterns: ['(', '\\B@all\\b'] })).toBe(true)
})
test('P2', () => { expect(mhCanApprove(['9'], '9')).toBe(true); expect(mhCanApprove(['9'], '2')).toBe(false); expect(mhCanApprove([], '2')).toBe(false) })
test('P3 分鐘窗', () => {
  const h = new Map(); for (let i = 0; i < 5; i++) expect(mhOverLimit(h, 'a', false, i * 10_000)).toBe(false)
  expect(mhOverLimit(h, 'a', false, 59_900)).toBe(true)
  expect(mhOverLimit(h, 'b', false, 59_900)).toBe(false)
  expect(mhOverLimit(h, 'a', false, 60_000)).toBe(false)
  expect(mhOverLimit(h, 'a', false, 60_001)).toBe(true)
})
test('P3 小時窗與不計入被拒', () => {
  const h = new Map(); for (let i = 0; i < 60; i++) expect(mhOverLimit(h, 'a', false, i * 13_000)).toBe(false)
  expect(mhOverLimit(h, 'a', false, 60 * 13_000)).toBe(true)
  expect(mhOverLimit(h, 'a', false, 3_599_999)).toBe(true)
  expect(mhOverLimit(h, 'a', false, 3_600_000)).toBe(false)
})
test('P3 名單內不限', () => { const h = new Map(); for (let i = 0; i < 100; i++) expect(mhOverLimit(h, 'a', true, 0)).toBe(false) })
test('接線', () => {
  expect(t).toContain('if (permMatch && mhCanApprove(result.access.allowFrom, msg.author.id)) {')
  expect(t.indexOf("result.action === 'pair'")).toBeLessThan(t.indexOf('patch v1 P3'))
  expect(t.indexOf('patch v1 P3')).toBeLessThan(t.indexOf('patch v1 P2'))
  expect(t).not.toContain('if (msg.author.bot) return\n')
})
