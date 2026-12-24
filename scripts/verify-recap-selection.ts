// Runs the real daily recap route against canned Slack data and checks which
// conversations reach the post. Nothing leaves this machine: Slack, KV and the
// Claude API are all answered locally, and the fake Claude returns every
// candidate it is given, so this checks the selection and not the writing.
// Run:    npx tsx scripts/verify-recap-selection.ts
// Replay: npx tsx scripts/verify-recap-selection.ts <export.json> <ISO time of the run>
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { Settings, DateTime } from 'luxon'

type Msg = Record<string, any>
type Fixture = { channels: Record<string, { messages: Msg[] }>; threads: Record<string, Msg[]>; users: Record<string, Msg> }

const [SHARE, BUILD, GENERAL, INTRO, MEMES] = ['C0AQJTEV3J7', 'C0ATE9CDJTA', 'C0AQ7E7DEQM', 'C0ASZEEDZDF', 'C0B06MAR9QF']
const [file, runAt = '2026-12-24T08:00:00-05:00'] = process.argv.slice(2)
const at = (iso: string) => DateTime.fromISO(iso).toSeconds().toFixed(6)

function sample(): Fixture {
  const fx: Fixture = { channels: {}, threads: {}, users: {} }
  const add = (ch: string, user: string, iso: string, replies: string[] = [], reactions = 0, extra: Msg = {}) => {
    const ts = at(iso)
    const m: Msg = { ts, user, text: `${user} wrote something long enough to be a real post.`, ...extra }
    if (reactions) m.reactions = [{ name: 'x', count: reactions }]
    if (replies.length) {
      m.reply_count = replies.length
      m.latest_reply = at(replies[replies.length - 1])
      fx.threads[`${ch}:${ts}`] = [m, ...replies.map((r) => ({ ts: at(r), user: 'Replier', text: `Reply written ${r}` }))]
    }
    ;(fx.channels[ch] ??= { messages: [] }).messages.push(m)
  }
  add(SHARE, 'BusyThread', '2026-12-23T09:00-05:00', ['2026-12-23T09:05-05:00'])
  add(BUILD, 'OneReaction', '2026-12-23T18:00-05:00', [], 1)
  add(MEMES, 'OtherChannel', '2026-12-23T07:00-05:00', ['2026-12-23T07:30-05:00'])
  add(SHARE, 'WokenThread', '2026-12-15T09:00-05:00', ['2026-12-15T10:00-05:00', '2026-12-23T11:00-05:00'], 9)
  add(SHARE, 'SleepingThread', '2026-12-16T09:00-05:00', ['2026-12-16T10:00-05:00'], 9)
  add(SHARE, 'ThisMorningOnly', '2026-12-17T09:00-05:00', ['2026-12-24T07:30-05:00'])
  add(GENERAL, 'NoEngagement', '2026-12-23T12:00-05:00')
  add(GENERAL, 'PostedToday', '2026-12-24T07:00-05:00', ['2026-12-24T07:10-05:00'])
  add(GENERAL, 'ShownYesterday', '2026-12-22T09:00-05:00', ['2026-12-23T09:00-05:00'])
  add(GENERAL, 'TheBot', '2026-12-23T08:00-05:00', [], 5, { bot_id: 'B1' })
  return fx
}

const fx: Fixture = file ? JSON.parse(readFileSync(file, 'utf8')) : sample()
let kvWrites: any[][] = []
const slackPosts: string[] = []
const joined = new Set<string>() // the bot starts outside #memes
const shownYesterday = 'https://slack.com/archives/C0AQ7E7DEQM/p' + at('2026-12-22T09:00-05:00').replace('.', '')

const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    if (req.url?.includes('/v1/messages')) {
      const prompt: string = JSON.parse(body).messages[0].content
      const conversations = prompt.split('--- Conversation ').slice(1).map((b) => {
        const f = (k: string) => b.match(new RegExp(`^${k}: (.*)$`, 'm'))?.[1] ?? ''
        return { author: f('Author'), channel: f('Channel').slice(1), summary: 'S'.repeat(159) + '.', replier_sentence: b.includes('  • ') ? 'R'.repeat(124) + '.' : null, permalink: f('Permalink') }
      })
      return res.end(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ conversations, intros: [] }) }] }))
    }
    const cmd = JSON.parse(body || '[]')
    const run = (c: any[]) => { if (c[0]?.toLowerCase() !== 'get') kvWrites.push(c); return { result: c[1] === 'last_posted_keys' ? [shownYesterday] : null } }
    res.end(JSON.stringify(Array.isArray(cmd[0]) ? cmd.map(run) : run(cmd)))
  })
})

globalThis.fetch = ((real) => async (input: any, init?: any) => {
  const url = new URL(String(input?.url ?? input))
  if (url.hostname === '127.0.0.1') return real(input, init)
  const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } })
  if (url.hostname !== 'slack.com') return new Response('', { status: 404 })
  const p = url.searchParams
  const method = url.pathname.split('/').pop()
  const inWindow = (m: Msg) => Number(m.ts) > Number(p.get('oldest') ?? 0) && Number(m.ts) < Number(p.get('latest') ?? Infinity)
  if (method === 'conversations.join') { joined.add(JSON.parse(init.body).channel); return json({ ok: true }) }
  if (method === 'conversations.history' && p.get('channel') === MEMES && !joined.has(MEMES)) return json({ ok: false, error: 'not_in_channel' })
  if (method === 'conversations.history') return json({ ok: true, messages: (fx.channels[p.get('channel')!]?.messages ?? []).filter(inWindow) })
  if (method === 'conversations.replies') {
    const [parent, ...rest] = fx.threads[`${p.get('channel')}:${p.get('ts')}`] ?? []
    return json({ ok: true, messages: [parent, ...rest.filter(inWindow)] })
  }
  if (method === 'users.info') {
    const id = p.get('user')!
    return json({ ok: true, user: { profile: fx.users[id] ?? { display_name: id } } })
  }
  if (method === 'chat.postMessage') { slackPosts.push(JSON.parse(init.body).text); return json({ ok: true, ts: '1' }) }
  throw new Error(`Unexpected Slack call: ${method}`)
})(globalThis.fetch)

async function main() {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as any).port}`
  Object.assign(process.env, {
    KV_REST_API_URL: base, KV_REST_API_TOKEN: 'x', ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: 'x', SLACK_BOT_TOKEN: 'x', CRON_SECRET: 'x',
    SLACK_CHANNEL_SHARE_AND_DISCUSS: SHARE, SLACK_CHANNEL_WHAT_IM_BUILDING: BUILD, SLACK_CHANNEL_GENERAL: GENERAL,
    SLACK_CHANNEL_INTRODUCE_YOURSELF: INTRO, SLACK_DM_TARGETS: '',
  })
  const now = DateTime.fromISO(runAt).toMillis() // read once: fromISO itself calls Settings.now
  Settings.now = () => now
  const { GET } = await import('../app/api/cron/route')
  const { NextRequest } = await import('next/server')
  const out = await (await GET(new NextRequest('http://x/api/cron', { headers: { authorization: 'Bearer x' } }))).json()
  const post = slackPosts[0] ?? ''
  console.log(post || out)
  if (file) return
  const has = (n: string) => post.includes(`|${n}>`)
  const keys = JSON.stringify(kvWrites.find((c) => c[1] === 'last_posted_keys') ?? '')
  const checks: Array<[string, boolean]> = [
    ['a busy thread is listed', has('BusyThread')],
    ['a post with one reaction is listed', has('OneReaction')],
    ['a full-length summary keeps its reply sentence', post.includes('R'.repeat(124))],
    ['a thread in the last recap is not repeated', !has('ShownYesterday')],
    ['a channel the bot had to join is read on the same run', has('OtherChannel')],
    ['an older thread with new replies is listed', has('WokenThread')],
    ['an older thread with no new replies is not', !has('SleepingThread')],
    ['an older thread answered only this morning waits a day', !has('ThisMorningOnly')],
    ['a post nobody answered is not listed', !has('NoEngagement')],
    ["today's post is not listed", !has('PostedToday')],
    ['the bot never quotes itself', !has('TheBot')],
    ['one message is posted', slackPosts.length === 1],
    ['the posted threads are remembered for tomorrow', keys.includes('C0B06MAR9QF')],
  ]
  for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (checks.some(([, ok]) => !ok)) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => server.close())
