export interface SlackReaction {
  name: string
  count: number
  users?: string[]
}

export interface SlackMessage {
  ts: string
  user?: string
  username?: string
  text: string
  type?: string
  subtype?: string
  reply_count?: number
  // ts of the newest reply. Set by Slack on any message that has a thread.
  latest_reply?: string
  // Set by Slack on anything posted through a bot token. Builder Bot's own
  // posts land in #general (the weekly BOW + leaderboard), so the daily recap
  // has to drop them or it cites itself.
  bot_id?: string
  attachments?: SlackAttachment[]
  // Present on the conversations.history payload when a message has reactions
  // (requires the reactions:read scope). Used by the weekly Builder of the Week
  // tally — no extra API call needed.
  reactions?: SlackReaction[]
}

export interface SlackReply {
  user?: string
  username?: string
  user_name?: string
  text: string
  ts: string
}

export interface SlackAttachment {
  title?: string
  text?: string
  title_link?: string
  from_url?: string
  thumb_url?: string
}

export interface PendingIntro {
  name: string
  summary: string
  collected_date: string // YYYY-MM-DD
  permalink?: string
}

export interface ConversationCandidate {
  channel_id: string
  channel_name: string
  ts: string
  user_name: string
  text: string
  replies: SlackReply[]
  reply_count: number // replies inside the window being reported
  older_post?: boolean // posted before the window, back because of new replies
  permalink: string
  url?: string
  url_content?: string
}

export interface IntroCandidate {
  ts: string
  raw_text: string
  user_id: string
  user_name: string
  permalink: string
}

export interface ScoredItem {
  candidate: ConversationCandidate
  decision: 'Include' | 'Skip'
  summary?: string
}

// --- Weekly "Builder of the Week" ---

export interface BuilderTopPost {
  ts: string
  permalink: string
  text: string
  channelName: string
  reactions: number
  replies: number
  // Engagement received on this post (reactions*2 + replies*3). Used only to
  // pick which of an author's posts is the standout — not added to any total.
  score: number
}

// Per-author aggregate over the scoring window.
// score = posts*5 + reactionsReceived*2 + reactionsGiven*1 + repliesWritten*3
export interface BuilderScore {
  userId: string
  userName: string
  // Breakdown by participation type
  posts: number              // original posts authored this week
  reactionsReceived: number  // reactions received on own posts
  reactionsGiven: number     // reactions given to others' posts
  repliesWritten: number     // thread replies written in others' threads
  // Legacy fields kept for BOW copy-generation (generateBuilderOfWeek input)
  totalReactions: number     // = reactionsReceived
  totalReplies: number       // reply_count received on own posts
  postCount: number          // = posts
  score: number
  topPost: BuilderTopPost    // best-scoring post; only valid when posts > 0
}

// Cumulative all-time record per member, persisted in KV.
export interface AllTimeEntry {
  userId: string
  name: string
  totalPts: number
  weeksParticipated: number
  lastActive: string // ISO week, e.g. "2026-W23"
}

// A past winner, kept in KV to enforce the no-repeat cooldown.
export interface RecentWinner {
  userId: string
  name: string
  week: string // ISO week, e.g. "2026-W23"
}

// Channel + message ts of the currently-pinned announcement, so the next
// week's run can unpin it before pinning the new one.
export interface BowPin {
  channel: string
  ts: string
}

// --- Referrer intro DM (TNB-633) ---

// The subset of Slack's user object the referrer DM reads. `is_invited_user`
// is only present (and true) while an invite is pending: Slack creates the
// account when the invite is sent, so that flag is what separates a real join
// from a pending invite. `profile.email` needs the users:read.email scope.
export interface SlackUser {
  id: string
  name?: string
  real_name?: string
  deleted?: boolean
  is_bot?: boolean
  is_app_user?: boolean
  is_invited_user?: boolean
  is_restricted?: boolean
  is_ultra_restricted?: boolean
  profile?: {
    real_name?: string
    display_name?: string
    first_name?: string
    email?: string
  }
}

// One person's card in the Linear team "TNB CRM".
export interface CrmCard {
  id: string          // Linear issue UUID
  identifier: string  // e.g. CRM-231
  title: string       // the person's name
  description: string
  url: string
  teamKey: string
  stateName: string   // e.g. "4. Accepted"
  stateType: string   // Linear workflow state type: backlog, unstarted, started, completed, canceled
  labels?: string[]   // label names, e.g. ["TNB MEMBERS", "TNB SLACK"]
}
