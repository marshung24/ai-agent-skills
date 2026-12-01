// 整合模擬：以 MCP 用戶端驅動原版與補強版 server.ts，驗入站、核准、限速與出站行為
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync, spawn } from 'child_process'
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
const REAL = execFileSync(join(import.meta.dir, 'plugin-dir.sh'), { encoding: 'utf8' }).trim()
const S = join(import.meta.dir, '../scripts/patch-bridge.ts')
async function boot(patched: boolean, port: number) {
  const d = mkdtempSync(join(tmpdir(), 'mhsim-')); cpSync(join(REAL, 'server.ts'), join(d, 'server.ts')); cpSync(join(REAL, 'package.json'), join(d, 'package.json')); symlinkSync(join(REAL, 'node_modules'), join(d, 'node_modules'))
  if (patched) execFileSync(process.execPath, [S, '--apply', '--file', join(d, 'server.ts')])
  const st = join(d, 'state'); mkdirSync(st)
  writeFileSync(join(st, 'access.json'), JSON.stringify({ dmPolicy: 'allowlist', allowFrom: ['9'], groups: { G1: { requireMention: true, allowFrom: [] } }, pending: {}, mentionPatterns: ['\\B@all\\b'] }))
  const p = spawn('bun', ['--preload', join(import.meta.dir, 'sim-preload.ts'), 'server.ts'], { cwd: d, env: { ...process.env, DISCORD_BOT_TOKEN: 'fake', DISCORD_STATE_DIR: st, SIM_PORT: String(port), SIM_REAL: REAL } })
  const msgs: any[] = []; let buf = '', err = ''; p.stderr.on('data', x => { err += x })
  p.stdout.on('data', x => { buf += x; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) msgs.push(JSON.parse(l)) } })
  const send = (o: any) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
  for (let i = 0; i < 200 && !(msgs.some(m => m.id === 1) && err.includes('gateway connected')); i++) await Bun.sleep(25)
  send({ method: 'notifications/initialized' })
  const post = (path: string, b: any = {}) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', body: JSON.stringify(b) }).then(r => r.json())
  let nid = 10
  return { p, err: () => err, send, post,
    // 送一則，回傳進到 session 的事件
    async in(b: any) { msgs.length = 0; await post('/m', b); await Bun.sleep(15); return msgs.filter(m => m.method?.startsWith('notifications/claude/channel')).map(m => ({ k: m.method.endsWith('permission') ? 'perm' : 'chat', ...m.params })) },
    async call(name: string, args: any) { const id = ++nid; send({ id, method: 'tools/call', params: { name, arguments: args } }); for (let i = 0; i < 100; i++) { const r = msgs.find(m => m.id === id); if (r) return r.result; await Bun.sleep(20) } },
    out: () => post('/out'), msgs }
}
const at = { content: '<@1> hi', mentions: ['1'] }
let seq = 100; const who = () => String(++seq)   // 每則換發話者，避免碰到限速
for (const patched of [false, true]) describe(patched ? '補強版' : '原版', () => {
  let s: Awaited<ReturnType<typeof boot>>
  beforeAll(async () => { s = await boot(patched, patched ? 18782 : 18781) }); afterAll(() => { s.p.kill() })
  const n = async (b: any) => (await s.in({ ch: 'G1', from: who(), ...b })).filter(x => x.k === 'chat').length
  test('真人觸發矩陣', async () => {
    expect(await n(at)).toBe(1); expect(await n({ content: 'x', repliedUser: '1', ref: '5', refAuthor: '1' })).toBe(1); expect(await n({ content: 'x', ref: '5', refAuthor: '1' })).toBe(1)
    expect(await n({ content: '@everyone x', everyone: true })).toBe(1); expect(await n({ content: '<@&R1> x', roles: ['R1'] })).toBe(1); expect(await n({ content: '@all x' })).toBe(1)
    expect(await n({ content: '一般' })).toBe(0); expect(await n({ ...at, ch: 'G2' })).toBe(0)
  })
  test('私訊：名單內入站、名單外丟棄', async () => { expect(await n({ ch: 'DMO', from: '9', content: 'hi' })).toBe(1); expect(await n({ ch: 'DMX', from: '7', content: 'hi' })).toBe(0) })
  test('討論串：隨父頻道授權，chat_id 為討論串', async () => { const r = await s.in({ ch: 'TH', from: who(), ...at }); expect(r.length).toBe(1); expect(r[0].meta.chat_id).toBe('TH'); expect(r[0].meta.user_id).toBeDefined(); expect(Object.keys(r[0].meta).sort()).toEqual(['chat_id', 'message_id', 'ts', 'user', 'user_id']) })
  test('bot 觸發矩陣', async () => {
    const e = patched ? 1 : 0
    expect(await n({ bot: true, ...at })).toBe(e); expect(await n({ bot: true, content: '@all 【徵詢】' })).toBe(e); expect(await n({ bot: true, ch: 'TH', ...at })).toBe(e)
    for (const b of [{ content: '收到！', repliedUser: '1', ref: '5', refAuthor: '1' }, { content: 'x', ref: '5', refAuthor: '1' }, { content: '@everyone', everyone: true }, { content: '<@&R1>', roles: ['R1'] }, { content: '`<@1>`' }, { content: '一般' }, { ...at, ch: 'G2' }, { ...at, ch: 'DMB' }, { ...at, webhook: 'w' }, { ...at, from: '1' }]) expect(await n({ bot: true, ...b })).toBe(0)
  })
  test('文字核准', async () => {
    const perm = async (b: any) => (await s.in(b)).filter(x => x.k === 'perm').length
    expect(await perm({ ch: 'G1', from: who(), content: 'yes abcde', ref: '5', refAuthor: '1' })).toBe(patched ? 0 : 1)   // 非負責人回覆 bot
    expect(await perm({ ch: 'G1', from: who(), bot: true, content: 'yes abcde', ref: '5', refAuthor: '1' })).toBe(0)
    expect(await perm({ ch: 'DMO', from: '9', content: 'yes abcde' })).toBe(1); expect(await perm({ ch: 'G1', from: '9', content: 'no abcde', ref: '5', refAuthor: '1' })).toBe(1)
    if (patched) expect((await s.in({ ch: 'G1', from: who(), content: 'yes abcde', ref: '5', refAuthor: '1' }))[0].k).toBe('chat')
  })
  test('核准提示只私訊負責人，按鈕驗名單', async () => {
    await s.out(); s.send({ method: 'notifications/claude/channel/permission_request', params: { request_id: 'abcde', tool_name: 'Bash', description: 'd', input_preview: '{}' } }); await Bun.sleep(60)
    expect((await s.out()).filter((x: any) => x.dm).map((x: any) => x.dm)).toEqual(['9'])
    s.msgs.length = 0; await s.post('/button', { id: 'perm:allow:abcde', user: '7' }); expect(s.msgs.filter(m => m.method?.endsWith('permission')).length).toBe(0)
    await s.post('/button', { id: 'perm:allow:abcde', user: '9' }); expect(s.msgs.filter(m => m.method?.endsWith('permission')).length).toBe(1)
  })
  test('限速', async () => {
    const burst = async (b: any) => { let c = 0; for (let i = 0; i < 6; i++) c += (await s.in({ ch: i % 2 ? 'TH' : 'G1', ...b })).length; return c }
    expect(await burst({ from: 'U', ...at })).toBe(patched ? 5 : 6); expect(await burst({ from: 'B', bot: true, ...at })).toBe(patched ? 5 : 0); expect(await burst({ from: '9', ...at })).toBe(6)
    if (patched) { await s.out(); expect((await s.in({ ch: 'G1', from: 'U', ...at })).length).toBe(0); expect((await s.out()).length).toBe(0); expect(s.err()).toContain('rate limited sender U'); expect(s.err()).not.toContain('<@1>') }
  })
  test('出站：未授權目標被拒、歷史上限、分段', async () => {
    expect((await s.call('reply', { chat_id: 'G2', text: 'x' })).isError).toBe(true); expect((await s.call('reply', { chat_id: 'DMX', text: 'x' })).isError).toBe(true); expect((await s.call('fetch_messages', { channel: 'G2' })).isError).toBe(true)
    await s.out(); await s.call('fetch_messages', { channel: 'TH', limit: 500 }); expect((await s.out())[0]).toEqual({ fetch: 'TH', limit: 100 })
    await s.call('reply', { chat_id: 'G1', text: '<@2> ' + 'a'.repeat(2095), reply_to: '5' }); const o = await s.out(); expect(o.length).toBe(2); expect(o[0].content.startsWith('<@2>')).toBe(true); expect(o[1].content.includes('<@2>')).toBe(false); expect(o[1].reply).toBeUndefined()
  })
  test('重啟後主動私訊負責人', async () => { expect((await s.call('reply', { chat_id: 'DMO', text: 'x' })).isError).toBeFalsy() })
})
