import { SlackMessage, SlackReply, SlackUser } from './types'

const SLACK_BASE = 'https://slack.com/api'

async function slackGet(method: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const url = new URL(`${SLACK_BASE}/${method}`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` },
  })

  const data = (await res.json()) as Record<string, unknown>
  if (!data.ok) throw new Error(`Slack ${method} failed: ${data.error}`)
  return data
}

async function slackPost(method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(`${SLACK_BASE}/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const data = (await res.json()) as Record<string, unknown>
  if (!data.ok) throw new Error(`Slack ${method} failed: ${data.error}`)
  return data
}

// Per-invocation user name cache
const userCache = new Map<string, string>()

export async function getUserName(userId: string): Promise<string> {
  if (userCache.has(userId)) return userCache.get(userId)!
  try {
    const data = await slackGet('users.info', { user: userId })
    const profile = (data.user as Record<string, Record<string, string>>)?.profile
    const name = profile?.display_name || profile?.real_name || userId
    userCache.set(userId, name)
    return name
  } catch {
    return userId
  }
}

async function joinChannel(channelId: string): Promise<void> {
  await slackPost('conversations.join', { channel: channelId })
}

// True for anything Builder Bot or any other app posted. conversations.history
// stamps bot_id on those, and chat.postMessage with a custom username also sets
// subtype 'bot_message'. Either marker is enough to disqualify a message from
// being quoted back as community conversation.
export function isBotAuthored(m: SlackMessage): boolean {
  return !!m.bot_id || m.subtype === 'bot_message'
}

// `latest` bounds the window on the right. Without it Slack returns everything
// up to the moment of the call, which is how the 9 AM run kept picking up posts
// made at 8:55 that same morning.
export async function getChannelMessages(
  channelId: string,
  oldest: number,
  latest?: number,
): Promise<SlackMessage[]> {
  const messages: SlackMessage[] = []
  let cursor: string | undefined

  do {
    const params: Record<string, string> = {
      channel: channelId,
      oldest: oldest.toString(),
      limit: '200',
    }
    if (latest !== undefined) {
      params.latest = latest.toString()
      params.inclusive = 'false'
    }
    if (cursor) params.cursor = cursor

    let data: Record<string, unknown>
    try {
      data = await slackGet('conversations.history', params)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!msg.includes('not_in_channel')) throw err
      // Auto-join the channel and retry once (requires channels:join scope).
      // Retried here: a `continue` would test the empty cursor and end the loop.
      await joinChannel(channelId)
      data = await slackGet('conversations.history', params)
    }

    const msgs = (data.messages as SlackMessage[]) ?? []
    // Filter to user messages only (skip join/leave/etc)
    const userMsgs = msgs.filter(
      (m) => !m.subtype || m.subtype === 'bot_message'
    )
    messages.push(...userMsgs)

    const meta = data.response_metadata as Record<string, string> | undefined
    cursor = meta?.next_cursor || undefined
  } while (cursor)

  return messages
}

// `oldest` / `latest` keep only the replies written inside that window, so an
// older thread that woke up is judged on what is new in it.
export async function getThreadReplies(
  channelId: string,
  ts: string,
  oldest?: number,
  latest?: number,
): Promise<SlackReply[]> {
  try {
    const params: Record<string, string> = { channel: channelId, ts, limit: '200' }
    if (oldest !== undefined) params.oldest = oldest.toString()
    if (latest !== undefined) params.latest = latest.toString()
    const data = await slackGet('conversations.replies', params)
    const msgs = (data.messages as SlackMessage[]) ?? []
    // Skip the parent and anything a bot wrote. Resolve display names for repliers
    // so the LLM can name them in the recap (avoids "one user noted" patterns).
    const tail = msgs.filter((m) => m.ts !== ts && !isBotAuthored(m))
    return await Promise.all(
      tail.map(async (m) => ({
        user: m.user,
        username: m.username,
        user_name: m.user ? await getUserName(m.user) : (m.username ?? ''),
        text: m.text,
        ts: m.ts,
      }))
    )
  } catch {
    return []
  }
}

export async function postMessage(channelId: string, text: string): Promise<void> {
  await slackPost('chat.postMessage', {
    channel: channelId,
    text,
    username: 'Builder Bot',
    icon_emoji: ':hammer_and_wrench:',
    // Brian (May 6 PM) doesn't want unfurl previews under each item — the
    // visual noise broke the scannable design. Permalinks now live inline
    // as <URL|Author> hyperlinks; these flags suppress any preview Slack
    // would otherwise generate.
    unfurl_links: false,
    unfurl_media: false,
  })
}

// Like postMessage, but returns the ts of the message that was created so the
// caller can pin it (the weekly Builder of the Week flow pins its own post).
export async function postAndGetTs(channelId: string, text: string): Promise<string> {
  const data = await slackPost('chat.postMessage', {
    channel: channelId,
    text,
    username: 'Builder Bot',
    icon_emoji: ':hammer_and_wrench:',
    unfurl_links: false,
    unfurl_media: false,
  })
  return data.ts as string
}

export async function pinMessage(channelId: string, ts: string): Promise<void> {
  await slackPost('pins.add', { channel: channelId, timestamp: ts })
}

// Unpin a previously-pinned message. Already-unpinned / no-pin errors are
// non-fatal — we don't want a stale pin reference to block the new pin.
export async function unpinMessage(channelId: string, ts: string): Promise<void> {
  try {
    await slackPost('pins.remove', { channel: channelId, timestamp: ts })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.log(`[builder-bot] unpin non-fatal: ${msg}`)
  }
}

export function makeDeepLink(channelId: string, ts: string): string {
  const tsClean = ts.replace('.', '')
  return `https://slack.com/archives/${channelId}/p${tsClean}`
}

// Returns the user IDs of everyone who replied in a thread, excluding the
// parent message author. Used by the weekly leaderboard to credit reply-writers.
export async function getReplyAuthors(channelId: string, parentTs: string): Promise<string[]> {
  try {
    const data = await slackGet('conversations.replies', { channel: channelId, ts: parentTs, limit: '50' })
    const messages = (data.messages ?? []) as Array<{ ts: string; user?: string }>
    return messages
      .filter((m) => m.ts !== parentTs && m.user)
      .map((m) => m.user as string)
  } catch {
    return []
  }
}

// --- Referrer intro DM (TNB-633) ---

// Fresh user object, or null if Slack does not know the ID. Never cached: the
// referrer DM depends on is_invited_user and deleted being current.
export async function getUserInfo(userId: string): Promise<SlackUser | null> {
  try {
    const data = await slackGet('users.info', { user: userId })
    return (data.user as SlackUser) ?? null
  } catch (err) {
    console.log(`[builder-bot] users.info ${userId}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

// Needs the users:read.email scope. Without it Slack answers missing_scope
// and this returns null, so the caller falls back to name matching.
export async function lookupUserByEmail(email: string): Promise<SlackUser | null> {
  try {
    const data = await slackGet('users.lookupByEmail', { email })
    return (data.user as SlackUser) ?? null
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!msg.includes('users_not_found')) console.log(`[builder-bot] users.lookupByEmail: ${msg}`)
    return null
  }
}

// Every user in the workspace, paginated (Slack's request param is `cursor`).
// Capped at 20 pages of 200 so a cursor bug can never loop forever.
export async function listUsers(): Promise<SlackUser[]> {
  const users: SlackUser[] = []
  let cursor: string | undefined
  for (let page = 0; page < 20; page++) {
    const params: Record<string, string> = { limit: '200' }
    if (cursor) params.cursor = cursor
    const data = await slackGet('users.list', params)
    users.push(...((data.members as SlackUser[]) ?? []))
    cursor = (data.response_metadata as Record<string, string> | undefined)?.next_cursor || undefined
    if (!cursor) break
  }
  return users
}
