// 假 discord.js：只替換連線，提及判斷沿用套件真正的 MessageMentions.has；由 HTTP 注入事件、回傳送出紀錄
import { plugin } from 'bun'
import { EventEmitter } from 'events'
const REAL = process.env.SIM_REAL!
const MM = require(REAL + '/node_modules/discord.js/src/structures/MessageMentions.js').MessageMentions ?? require(REAL + '/node_modules/discord.js/src/structures/MessageMentions.js')
const out: any[] = []; let seq = 1000; let client: any
const ChannelType = { GuildText: 0, DM: 1, GuildAnnouncement: 5, PublicThread: 11 }
const mkChan = (c: any) => ({ id: c.id, type: c.type, parentId: c.parentId ?? null, recipientId: c.recipientId, isTextBased: () => true, isThread: () => c.type === 11,
  sendTyping: async () => {}, send: async (m: any) => { const id = String(++seq); out.push({ ch: c.id, id, content: m.content, files: m.files?.length ?? 0, reply: m.reply?.messageReference }); return { id } },
  messages: { fetch: async (o: any) => { out.push({ fetch: c.id, ...o }); return new Map() } } })
const chans: Record<string, any> = { G1: { id: 'G1', type: 0 }, G2: { id: 'G2', type: 0 }, TH: { id: 'TH', type: 11, parentId: 'G1' }, DMO: { id: 'DMO', type: 1, recipientId: '9' }, DMX: { id: 'DMX', type: 1, recipientId: '7' }, DMB: { id: 'DMB', type: 1, recipientId: '2' } }
class Client extends EventEmitter { user: any = { id: '1', tag: 'me#1' }; application = {}; constructor() { super(); client = this }
  channels = { fetch: async (id: string) => chans[id] ? mkChan(chans[id]) : null }
  users = { fetch: async (id: string) => ({ send: async (m: any) => { out.push({ dm: id, content: m.content }) } }) }
  async login() { setTimeout(() => this.emit('ready', this), 10) } async destroy() {} }
class B { setCustomId() { return this } setLabel() { return this } setEmoji() { return this } setStyle() { return this } addComponents() { return this } }
plugin({ name: 'fake-discord', setup(b) { b.module('discord.js', () => ({ loader: 'object', exports: { Client, GatewayIntentBits: {}, Partials: {}, ChannelType, MessageType: { ThreadStarterMessage: 21 }, ButtonBuilder: B, ButtonStyle: {}, ActionRowBuilder: B } })) } })
function mentionsOf(m: any) {
  const users = new Map((m.mentions ?? []).map((id: string) => [id, { id }])); if (m.repliedUser) users.set(m.repliedUser, { id: m.repliedUser })
  const roles = new Map((m.roles ?? []).map((id: string) => [id, { id }]))
  return { has: (u: any, o?: any) => MM.prototype.has.call({ client: { users: { resolve: (x: any) => x }, channels: { resolve: () => null } }, everyone: !!m.everyone, repliedUser: m.repliedUser ? { id: m.repliedUser } : null, users, roles, channels: new Map(), parsedUsers: new Map(),
    guild: { roles: { resolve: () => null }, members: { resolve: () => ({ roles: { cache: new Map([['R1', {}]]) } }) } } }, u, o), users }
}
Bun.serve({ port: Number(process.env.SIM_PORT), async fetch(req) {
  const b: any = await req.json().catch(() => ({})); const p = new URL(req.url).pathname
  if (p === '/out') { const r = out.splice(0); return Response.json(r) }
  if (p === '/button') { let replied: any = null; client.emit('interactionCreate', { isButton: () => true, customId: b.id, user: { id: b.user }, message: { content: 'x' }, reply: async (r: any) => { replied = r; out.push({ button: r.content }) }, update: async (r: any) => { out.push({ buttonUpdate: r.content ?? '' }) } }) ; await Bun.sleep(30); return Response.json({}) }
  const ch = mkChan(chans[b.ch])
  client.emit('messageCreate', { id: String(++seq), type: b.type ?? 0, author: { id: b.from, bot: !!b.bot, username: 'u' + b.from }, webhookId: b.webhook ?? null, channel: ch, channelId: ch.id, content: b.content ?? '', createdAt: new Date(), attachments: new Map(),
    mentions: mentionsOf(b), reference: b.ref ? { messageId: b.ref } : null, fetchReference: async () => ({ author: { id: b.refAuthor } }), react: async () => {}, reply: async (r: any) => { out.push({ msgReply: r }) } })
  await Bun.sleep(25); return Response.json({})
} })
