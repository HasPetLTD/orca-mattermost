import { botContext } from './bot-context'
import { execFile } from 'node:child_process'
import { userInfo } from 'node:os'
import { accountPrefix } from './account'
import { createGithubIssue, type GithubRun } from './github'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  MattermostClient,
  MmApiError,
  mapChannel,
  mapNotifyProps,
  mapPost,
  mapReaction,
  normalizeServerUrl,
  type NotifyProps,
  type RawReaction,
} from './mm-client'
import { createAttachmentOpener } from './attachments'
import { CALL_PROP, DECLINE_EMOJI, callMessage, createRinger, readCallProp } from './calls'
import { createDevLinks } from './dev-links'
import { Inbox, inboxKey, textMentions } from './inbox'
import { createBotMentions } from './bot-mentions'
import { createOrcaBridge } from './orca-bridge'
import { createLinear, defaultLinearRun, DRAFT_SYSTEM_PROMPT, parseDrafts, type CreatedIssue, type LinearIssueInfo, type LinearRun } from './linear'
import { buildTranscript, findClaude, runClaude } from './summarize'
import type {
  CallInfo,
  ChannelPreview,
  ConnectionStatus,
  FollowedThread,
  InboxItem,
  MmCategory,
  MmChannel,
  MmPost,
  MmStateSnapshot,
  MmTeam,
  MmUser,
  NotifyLogEntry,
  NotifyMode,
} from './protocol'

const SECRET_TOKEN_KEY = 'mm_token'
const STORAGE_SELECTED_TEAM = 'selectedTeamId'
const DEFAULT_SERVER_URL = ''
const INVITE = /^[\w-]+\.[\w-]+$/

function trustedGateway(settings: Record<string, unknown>, server: string): string {
  if (!server.startsWith('https://') || !settings.callsForServer || !settings.callsGateway) return ''
  try {
    if (normalizeServerUrl(String(settings.callsForServer)) !== server) return ''
    const gateway = normalizeServerUrl(String(settings.callsGateway))
    return gateway.startsWith('https://') ? gateway : ''
  } catch {
    return ''
  }
}

// Times for the socket watchdog, missed-message catch-up and repeats. Tests make them short.
const DEFAULT_TIMING = {
  pingMs: 25_000,
  /** No message (not even a ping answer) for this long: the socket is dead, reconnect. */
  silentMs: 70_000,
  tickMs: 10_000,
  /** A tick this late means the Mac slept: reconnect at once. */
  wakeGapMs: 45_000,
  /** Gaps between repeats of an unanswered DM or mention; the last gap repeats until it is read. */
  repeatGapsMs: [10, 30, 60, 120].map((m) => m * 60_000),
  /** Local hours [from, to) without repeats; what falls due comes as one summary after it. */
  quietHours: [22, 8] as [number, number] | null,
  /** The newest message stays in the status bar this long. */
  flashMs: 60_000,
  reconnectDelaysMs: [1_000, 2_000, 5_000, 10_000, 20_000],
}
export type WorkerTiming = typeof DEFAULT_TIMING
// Server clocks drift; look a little further back than the last live moment.
const CATCH_UP_MARGIN_MS = 120_000
// A panel that opens after a status bar press takes the message to show this long.
const OPEN_TARGET_TTL_MS = 20_000
const NOTIFY_LOG_MAX = 100
const OFFLINE_BANNER_GRACE_MS = 5_000
// Raw bytes per chunk: base64 grows by 4/3 and Orca rejects worker answers above 1 MiB.
const FILE_CHUNK_BYTES = 512 * 1024
// Orca's save dialog accepts at most 64 MiB.
const FILE_MAX_BYTES = 64 * 1024 * 1024
const FILE_CACHE_TTL_MS = 120_000
// Mattermost's default limit is 100 MB; keep uploads smaller to bound worker memory.
const UPLOAD_MAX_BYTES = 50 * 1024 * 1024
const NOTIFY_MODES: readonly NotifyMode[] = ['server', 'mentions', 'all', 'mute']

type WsLike = {
  readyState: number
  send(data: string): void
  close(): void
  addEventListener(type: string, listener: (event: unknown) => void): void
}

// Discard CLI output, which can contain identifying account information.
async function cliReady(tool: 'gh' | 'claude', args: string[]): Promise<boolean> {
  const file = tool === 'claude' ? findClaude() : tool
  if (!file) return false
  const { username } = userInfo()
  return new Promise((resolve) => {
    const child = execFile(file, args, {
      timeout: 8000, maxBuffer: 64 * 1024, windowsHide: true,
      env: { ...process.env, USER: username, LOGNAME: username, GH_PROMPT_DISABLED: '1' },
    }, err => resolve(!err))
    child.stdin?.end()
  })
}

export type WorkerDeps = {
  cliReady?: typeof cliReady
  fetchImpl?: typeof fetch
  createWebSocket?: (url: string) => WsLike
  githubRun?: GithubRun
  botCli?: LinearRun
  linearRun?: LinearRun
  runModel?: (prompt: string, system?: string) => Promise<string>
  timing?: Partial<WorkerTiming>
}

export function createMattermostWorker(deps: WorkerDeps = {}) {
  const client = new MattermostClient(deps.fetchImpl ?? fetch)
  const linear = createLinear(deps.linearRun)
  const runModel = deps.runModel ?? ((prompt: string, system?: string) => runClaude(prompt, system))
  const timing: WorkerTiming = { ...DEFAULT_TIMING, ...deps.timing }
  const makeWs: (url: string) => WsLike =
    deps.createWebSocket ?? ((url) => new WebSocket(url) as unknown as WsLike)

  let orcaApi: OrcaWorkerApi | null = null
  let status: ConnectionStatus = 'logged_out'
  let sessionEpoch = 0
  let prefix = ''
  let bridge: ReturnType<typeof createOrcaBridge>
  let mentions: ReturnType<typeof createBotMentions>
  let serverUrl = DEFAULT_SERVER_URL
  let callsGateway = ''
  let notifyMode: NotifyMode = 'server'
  let myNotifyProps: NotifyProps = mapNotifyProps()
  let token: string | null = null
  let me: MmUser | null = null
  let lastError: string | null = null
  let teams: MmTeam[] = []
  let selectedTeamId: string | null = null
  const channelsById = new Map<string, MmChannel>()
  const usersById = new Map<string, MmUser>()
  const categoriesByTeam = new Map<string, MmCategory[]>()
  // DMs (other user id) and group DMs (channel id) closed in the sidebar.
  let hiddenDms = new Set<string>()
  const previews = new Map<string, ChannelPreview>()
  const inbox = new Inbox()
  // Threads the server last reported with unread replies; opening one marks it read there.
  const serverUnreadThreads = new Set<string>()
  // Thread roots I wrote or replied to; used when the server sends no `followers` list.
  const myThreadRoots = new Set<string>()
  const rootAuthorById = new Map<string, string>()
  // Threads checked for my replies: root id → I wrote in it.
  const participatedRoots = new Map<string, boolean>()
  const uploads = new Map<string, { parts: Buffer[]; size: number }>()
  const fileCache = new Map<
    string,
    { buf: Buffer; mimeType: string; timer: ReturnType<typeof setTimeout> }
  >()

  let ws: WsLike | null = null
  let wsSeq = 1
  let pingTimer: ReturnType<typeof setInterval> | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let offlineGraceTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let socketHelloSeen = false
  let stopped = false

  // Reliability: socket watchdog, catch-up after a gap, notification log, repeats.
  let lastWsMessageAt = 0
  let wsLive = false
  /** Last moment the socket delivered events; persisted, so a restart catches up too. */
  let lastLiveAt = 0
  let lostAt = 0
  /** Set after a gap: the next inbox load notifies about what came in since this time. */
  let catchUpSince: number | null = null
  /** Posts this worker already handled live, so a catch-up does not notify twice. */
  const handledPosts = new Set<string>()
  let notifyLog: NotifyLogEntry[] = []
  let notifyLogDirty = false
  /** Escalation of unanswered DMs and mentions, by inbox key; persisted across restarts. */
  type Repeat = { stage: number; due: number; since: number; title: string; body: string; isDm: boolean }
  let repeats = new Map<string, Repeat>()
  let repeatsDirty = false
  /** False until the first inbox load: before it, an empty inbox says nothing about repeats. */
  let inboxReady = false
  let healthTimer: ReturnType<typeof setInterval> | null = null
  // In Orca itself: the newest message in the status bar; pressing it opens that message.
  let flash: { text: string; tooltip: string; tone: 'accent' | 'warning' } | null = null
  let flashTimer: ReturnType<typeof setTimeout> | null = null
  let lastTarget: { channelId: string; rootId: string } | null = null
  let pendingOpen: { channelId: string; rootId: string } | null = null
  let openRequestedAt = 0
  let callPickerRequestedAt = 0
  let callTimer: ReturnType<typeof setInterval> | null = null

  async function callParticipants(invite: string): Promise<number | null> {
    if (!callsGateway || !INVITE.test(invite)) return null
    const res = await fetch(`${callsGateway}/api/calls/status?invite=${encodeURIComponent(invite)}`, { redirect: 'error' }).catch(() => null)
    const data = res?.ok ? ((await res.json().catch(() => null)) as CallInfo | null) : null
    return data ? data.participants.length : null
  }

  const ringer = createRinger({
    participants: callParticipants,
    editPost: async (postId, message) => {
      if (token) await client.updatePost(serverUrl, token, postId, message)
    },
    decline: async (postId) => {
      if (token && me) await client.addReaction(serverUrl, token, me.id, postId, DECLINE_EMOJI)
    },
    ring: (call) => {
      const title = `📞 ${call.fromName}`
      void showNotification(title, call.groupName ? `is calling ${call.groupName}` : 'is calling you')
      void revealPanel().catch(() => undefined)
    },
    changed: (state) => {
      orcaApi?.panels.post('mm.callState', state)
      void updateStatusBar()
      // Follow the call (who joined, timeouts) only while something rings or shows.
      const busy = Boolean(state.incoming || state.outgoing)
      if (busy && !callTimer) callTimer = setInterval(() => void ringer.tick(), 3_000)
      if (!busy && callTimer) {
        clearInterval(callTimer)
        callTimer = null
      }
    },
  })
  let pluginKey: string | null = null
  let lastTickAt = 0
  let lastPersistAt = 0

  let focusManual = false
  let focusAuto = false
  let agentsBusy = false
  const held: { who: string; where: string; text: string }[] = []

  function focusActive(): boolean {
    return focusManual || (focusAuto && agentsBusy)
  }

  /** Call after any focus input changes; sends the digest when focus ends. */
  function onFocusChanged(wasActive: boolean): void {
    if (wasActive && !focusActive() && held.length) {
      const byWhere = new Map<string, number>()
      for (const h of held) byWhere.set(h.where, (byWhere.get(h.where) ?? 0) + 1)
      const parts = [...byWhere.entries()].sort((a, b) => b[1] - a[1]).map(([w, n]) => `${w}: ${n}`)
      const title = `While you were in focus: ${held.length} ${held.length === 1 ? 'message' : 'messages'}`
      void showNotification(title, parts.join(' · ').slice(0, 200))
      held.length = 0
    }
    broadcastState()
  }

  let viewingChannelId: string | null = null
  let viewingRootId: string | null = null
  let panelVisible = false
  let panelFocused = true

  function computeUnreadTotals(): { mentions: number; messages: number } {
    let mentions = 0
    let messages = 0
    for (const ch of channelsById.values()) {
      mentions += ch.mentionCount
      if (!ch.muted) messages += ch.unreadCount
    }
    return { mentions, messages }
  }

  function previewText(post: MmPost): string {
    const text = post.message.replace(/\s+/g, ' ').trim()
    return (text || (post.files.length ? `📎 ${post.files[0].name}` : '')).slice(0, 160)
  }

  /** Message text for a desktop notification: one line, without Markdown marks. */
  function notificationText(post: MmPost): string {
    const text = post.message
      .replace(/```[\s\S]*?```/g, ' [code] ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|__|~~|`/g, '')
      .replace(/^\s*(>|#{1,6})\s*/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
    return (text || (post.files.length ? `📎 ${post.files[0].name}` : '')).slice(0, 180)
  }

  function channelOut(ch: MmChannel): MmChannel {
    const preview = previews.get(ch.id)
    return preview ? { ...ch, preview } : ch
  }

  function usersFor(ids: Iterable<string>): Record<string, MmUser> {
    const out: Record<string, MmUser> = {}
    for (const id of ids) {
      const u = usersById.get(id)
      if (u) out[id] = u
    }
    return out
  }

  // Snoozed inbox cards: key -> time to show again. Persisted so a restart keeps them.
  let snoozes: Record<string, number> = {}
  // Threads I stopped following from the plugin: root id → what the Threads tab shows for it.
  let unfollowed: Record<string, FollowedThread> = {}
  let snoozeTimer: ReturnType<typeof setInterval> | null = null

  /** Thread cards for the Threads tab; DM and mention cards stay in the worker for repeats. */
  function inboxView() {
    const now = Date.now()
    const all = inbox.list().filter((i) => i.kind === 'thread')
    const items = all.filter((i) => !(snoozes[i.key] > now))
    return { items, users: usersFor(items.map((i) => i.post.userId)), snoozed: all.length - items.length }
  }

  // What the panel last got, so a DM or a mention that leaves the thread cards as they were sends nothing.
  let lastInboxSent = ''

  function publishInbox(): void {
    const view = inboxView()
    const sig = JSON.stringify([view.snoozed, view.items.map((i) => [i.key, i.at, i.count])])
    if (sig !== lastInboxSent) {
      lastInboxSent = sig
      orcaApi?.panels.post('mm.inboxChanged', view)
    }
    void updateStatusBar()
  }

  /**
   * A thread was read: drops its card and the DM and mention cards of its replies, so their
   * repeats stop. Opening the channel no longer does that, as replies are not channel unread.
   */
  function clearThreadCards(rootId: string): boolean {
    let changed = inbox.remove(`thread:${rootId}`)
    for (const item of inbox.list()) {
      if ((item.kind === 'dm' || item.kind === 'mention') && item.post.rootId === rootId && inbox.remove(item.key)) changed = true
    }
    if (changed) publishInbox()
    return changed
  }

  /** Wakes snoozed cards whose time came: shows them again with a reminder. */
  function checkSnoozes(): void {
    const now = Date.now()
    const due = Object.entries(snoozes).filter(([, until]) => until <= now)
    if (!due.length) return
    for (const [key] of due) {
      delete snoozes[key]
      const item = inbox.get(key)
      if (!item) continue
      const author = usersById.get(item.post.userId)
      const who = author?.displayName || author?.username || 'Mattermost'
      void showNotification(`⏰ Reminder · ${who}`, notificationText(item.post))
    }
    void orcaApi?.storage.set(prefix + 'snoozes', snoozes).catch(() => undefined)
    publishInbox()
  }

  function postMentionsMe(post: MmPost): boolean {
    return Boolean(me && textMentions(post.message, me.username))
  }

  /** Loads the last message of channels that have none yet; tells the panel when some came. */
  async function loadPreviews(teamId: string): Promise<void> {
    if (!token) return
    const epoch = sessionEpoch
    const authToken = token
    const queue = [...channelsById.values()].filter((c) => !previews.has(c.id))
    if (!queue.length) return
    let loaded = 0
    const workers = Array.from({ length: 6 }, async () => {
      for (let ch = queue.shift(); ch; ch = queue.shift()) {
        const res = await client.getChannelPosts(serverUrl, authToken, ch.id, { perPage: 1 }).catch(() => null)
        if (epoch !== sessionEpoch) return
        const last = res ? res.posts[res.order[0]] : undefined
        if (last) {
          previews.set(ch.id, { userId: last.userId, text: previewText(last), at: last.createAt })
          loaded++
        }
      }
    })
    await Promise.all(workers)
    if (!loaded || epoch !== sessionEpoch) return
    await resolveMissingUsers([...previews.values()].map((p) => p.userId))
    orcaApi?.panels.post('mm.channelsDirty', { teamId })
  }

  /** Fills channel previews and the inbox from the server: at sign-in, after a gap, for a new team. */
  async function loadPreviewsAndInbox(teamId: string): Promise<void> {
    if (!token || !me) return
    const epoch = sessionEpoch
    const authToken = token
    const meId = me.id
    const since = catchUpSince
    catchUpSince = null
    const found: { kind: 'dm' | 'mention' | 'thread'; post: MmPost; channel: MmChannel | undefined }[] = []
    const channels = [...channelsById.values()]
    await loadPreviews(teamId)
    if (epoch !== sessionEpoch) return

    // Cards read on another device while this worker was away: drop them, so repeats stop.
    for (const item of inbox.list()) {
      if (item.kind !== 'dm' && item.kind !== 'mention') continue
      const ch = channelsById.get(item.channelId)
      if (ch && ch.lastViewedAt >= item.at) inbox.remove(item.key)
    }

    for (const ch of channels) {
      const isDm = ch.type === 'D' || ch.type === 'G'
      if (!(ch.mentionCount > 0 || (isDm && ch.unreadCount > 0))) continue
      const posts = await client.getPostsSince(serverUrl, authToken, ch.id, ch.lastViewedAt).catch(() => [])
      if (epoch !== sessionEpoch) return
      for (const post of posts) {
        if (post.userId === meId || post.createAt <= ch.lastViewedAt || post.type.startsWith('system_')) continue
        const kind = isDm ? 'dm' : postMentionsMe(post) ? 'mention' : null
        if (!kind) continue
        inbox.add(kind, post, ch)
        found.push({ kind, post, channel: ch })
      }
    }
    const threads = await client.getUnreadThreads(serverUrl, authToken, meId, teamId).catch(() => [])
    if (epoch !== sessionEpoch) return
    for (const t of threads) {
      serverUnreadThreads.add(t.root.id)
      // Show the newest reply from someone else, not my own root post.
      const thread = await client.getThread(serverUrl, authToken, t.root.id).catch(() => null)
      if (epoch !== sessionEpoch) return
      const latest = thread
        ? Object.values(thread.posts)
            .filter((p) => p.userId !== meId && p.id !== t.root.id)
            .sort((a, b) => b.createAt - a.createAt)[0]
        : undefined
      inbox.add('thread', latest ?? t.root, channelsById.get(t.root.channelId), t.unreadReplies)
      if (latest) found.push({ kind: 'thread', post: latest, channel: channelsById.get(t.root.channelId) })
    }
    await resolveMissingUsers(inbox.list().map((i) => i.post.userId))
    if (epoch !== sessionEpoch) return
    inboxReady = true
    publishInbox()
    if (since !== null) await catchUp(found, since)
  }

  function snapshot(): MmStateSnapshot {
    const { mentions, messages } = computeUnreadTotals()
    return {
      status,
      serverUrl,
      callsGateway,
      accountPrefix: me ? prefix : '',
      notifyMode,
      me,
      error: lastError,
      unreadMentions: mentions,
      unreadMessages: messages,
      focus: { active: focusActive(), manual: focusManual, auto: focusAuto, agentsBusy, held: held.length },
    }
  }

  async function updateStatusBar(): Promise<void> {
    if (!orcaApi) return
    const { mentions, messages } = computeUnreadTotals()
    const waiting = waitingRepeats()
    let text = 'MM'
    let tone: 'neutral' | 'accent' | 'warning' | 'danger' = 'neutral'
    let tooltip = 'Mattermost'

    if (status === 'logged_out' || status === 'auth_required') {
      text = 'MM: sign in'
      tooltip = 'Mattermost: sign-in required'
    } else if (status === 'reconnecting') {
      text = 'MM: offline…'
      tone = 'warning'
      tooltip = 'Mattermost: reconnecting…'
    } else if (ringer.state().incoming) {
      const call = ringer.state().incoming!
      text = `📞 ${call.fromName} calling`
      tone = 'danger'
      tooltip = `Mattermost: ${call.fromName} is calling${call.groupName ? ` ${call.groupName}` : ' you'}. Click to answer`
    } else if (ringer.state().outgoing?.state === 'ringing') {
      text = '📞 Calling…'
      tone = 'accent'
      tooltip = 'Mattermost: calling. Click to open'
    } else if (flash && !focusActive()) {
      text = flash.text
      tone = flash.tone
      tooltip = flash.tooltip
    } else if (waiting.length) {
      // Stays yellow until every DM and mention in it is read, marked done or snoozed.
      const now = Date.now()
      text = `MM ● ${waiting.length} waiting${focusActive() ? ' ◐' : ''}`
      tone = 'warning'
      tooltip = `${clip(`Waiting for your answer: ${waiting.map(({ r }) => `${r.title} · ${ago(now - r.since)}`).join(', ')}`, 200)}\nClick to open the oldest`
    } else if (focusActive()) {
      text = held.length ? `MM ◐ ${held.length}` : 'MM ◐'
      tooltip = `Mattermost: focus${focusManual ? '' : ' (while agents work)'}, ${held.length} notifications held. DMs come through.`
    } else if (mentions > 0 || messages > 0) {
      text = mentions > 0 ? `MM ${mentions} · ${messages}` : `MM · ${messages}`
      tone = mentions > 0 ? 'accent' : 'neutral'
      tooltip = `Mattermost: ${mentions} mentions and DMs · ${messages} unread messages. Click to open`
    } else if (me) {
      tooltip = `Mattermost: @${me.username} (${serverUrl})`
    }

    await orcaApi.host
      .call('statusBar.update', { id: 'status', text, icon: 'bell', tone, tooltip })
      .catch(() => undefined)
  }

  function broadcastState(): void {
    const snap = snapshot()
    orcaApi?.panels.post('mm.stateChanged', snap)
    void updateStatusBar()
  }

  function clearTimers(): void {
    if (pingTimer) {
      clearInterval(pingTimer)
      pingTimer = null
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (offlineGraceTimer) {
      clearTimeout(offlineGraceTimer)
      offlineGraceTimer = null
    }
  }

  function closeSocket(): void {
    clearTimers()
    if (ws) {
      try {
        ws.close()
      } catch {
        // ignore close errors
      }
      ws = null
    }
  }

  async function resolveMissingUsers(ids: string[]): Promise<void> {
    if (!token) return
    const missing = ids.filter((id) => id && !usersById.has(id))
    if (missing.length === 0) return
    try {
      const epoch = sessionEpoch
      const loaded = await client.getUsersByIds(serverUrl, token, missing)
      if (epoch !== sessionEpoch) return
      for (const u of loaded) {
        usersById.set(u.id, u)
      }
    } catch {
      // ignore transient user lookup failures
    }
  }

  /**
   * Reloads teams, channels, members and categories. `scanInbox` also looks for unread DMs,
   * mentions and threads (sign-in, a gap, a new team); `notifyPanel` tells an open panel to reload.
   */
  async function refreshTeamsAndChannels(
    targetTeamId?: string,
    { scanInbox = true, notifyPanel = true }: { scanInbox?: boolean; notifyPanel?: boolean } = {}
  ): Promise<void> {
    if (!token || !me) return
    const epoch = sessionEpoch
    const freshTeams = await client.getTeams(serverUrl, token)
    if (epoch !== sessionEpoch) return
    teams = freshTeams
    const teamId =
      targetTeamId ??
      (selectedTeamId && teams.some((t) => t.id === selectedTeamId) ? selectedTeamId : teams[0]?.id) ??
      null
    selectedTeamId = teamId
    if (!teamId) return

    const [{ channels, members }, categories, hidden] = await Promise.all([
      client.getChannelsForTeam(serverUrl, token, teamId),
      client.getCategories(serverUrl, token, teamId).catch(() => [] as MmCategory[]),
      client.getHiddenDms(serverUrl, token).catch(() => hiddenDms),
    ])
    if (epoch !== sessionEpoch) return
    categoriesByTeam.set(teamId, categories)
    hiddenDms = hidden
    const memberByChannel = new Map(members.map((m) => [m.channel_id, m]))
    const dmUserIds = channels
      .filter((c) => c.type === 'D')
      .flatMap((c) => c.name.split('__'))
      .filter((id) => id && id !== me!.id)
    await resolveMissingUsers(dmUserIds)
    if (epoch !== sessionEpoch) return

    const userRecord: Record<string, MmUser> = {}
    for (const [id, u] of usersById.entries()) userRecord[id] = u

    // Channels left, removed or deleted elsewhere: the server no longer lists them.
    const listed = new Set(channels.map((c) => c.id))
    let inboxChanged = false
    for (const [id, c] of channelsById) {
      if ((c.teamId === teamId || c.type === 'D' || c.type === 'G') && !listed.has(id)) {
        channelsById.delete(id)
        previews.delete(id)
        if (inbox.removeChannel(id)) inboxChanged = true
      }
    }
    for (const raw of channels) {
      channelsById.set(raw.id, mapChannel(raw, memberByChannel.get(raw.id), me.id, userRecord))
    }
    broadcastState()
    if (inboxChanged) publishInbox()
    if (notifyPanel) orcaApi?.panels.post('mm.channelsDirty', { teamId })
    const load = scanInbox ? loadPreviewsAndInbox(teamId) : loadPreviews(teamId)
    void load.catch((err) => orcaApi?.log(`channel load: ${err instanceof Error ? err.message : err}`))
  }

  const threadSeenTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Marks a thread read on the server once for a burst of replies seen in the panel. */
  function markThreadSeenSoon(rootId: string): void {
    if (threadSeenTimers.has(rootId)) return
    threadSeenTimers.set(
      rootId,
      setTimeout(() => {
        threadSeenTimers.delete(rootId)
        serverUnreadThreads.delete(rootId)
        if (!token || !me || !selectedTeamId) return
        void client.markThreadRead(serverUrl, token, me.id, selectedTeamId, rootId).catch(() => undefined)
      }, 1_000)
    )
  }

  let channelsRefreshTimer: ReturnType<typeof setTimeout> | null = null
  /** One list refresh for a burst of sidebar, membership and preference events. */
  function scheduleChannelsRefresh(): void {
    if (channelsRefreshTimer) return
    channelsRefreshTimer = setTimeout(() => {
      channelsRefreshTimer = null
      void refreshTeamsAndChannels(selectedTeamId ?? undefined, { scanInbox: false }).catch(() => undefined)
    }, 500)
  }

  // Preference categories that change the channel list: closed DMs, favorites, sidebar, names.
  const LIST_PREFERENCES = new Set(['direct_channel_show', 'group_channel_show', 'favorite_channel', 'sidebar_settings', 'display_settings'])

  function preferencesTouchList(raw: unknown): boolean {
    if (typeof raw !== 'string') return true
    try {
      const list = JSON.parse(raw) as { category?: string }[]
      return !Array.isArray(list) || list.some((p) => LIST_PREFERENCES.has(String(p?.category)))
    } catch {
      return true
    }
  }

  function isHiddenDm(c: MmChannel): boolean {
    if (c.type === 'D') return Boolean(c.dmUserId && hiddenDms.has(c.dmUserId))
    return c.type === 'G' && hiddenDms.has(c.id)
  }

  async function handleUnauthorized(reason: string): Promise<void> {
    // One endpoint can answer 401 while the session is fine. Drop the token only when
    // /users/me rejects it too.
    if (token) {
      const epoch = sessionEpoch
      const stillValid = await client
        .getMe(serverUrl, token)
        .then(() => true)
        .catch((err) => !(err instanceof MmApiError && err.status === 401))
      if (epoch !== sessionEpoch) return
      if (stillValid) {
        orcaApi?.log(`401 from ${reason}; session still valid, keeping it`)
        return
      }
    }
    orcaApi?.log(`session rejected (${reason}); signing out`)
    resetAccount()
    status = 'auth_required'
    lastError = 'Session expired. Sign in again.'
    await orcaApi?.secrets.delete(SECRET_TOKEN_KEY).catch(() => undefined)
    broadcastState()
  }

  function isMentionForMe(rawPost: { message?: string; user_id?: string }, mentionsRaw?: string): boolean {
    if (!me) return false
    const list = parseIdList(mentionsRaw)
    if (list?.includes(me.id)) return true
    // The server's `mentions` list already applies the profile's mention keys and @channel setting.
    if (notifyMode === 'server') return false
    const text = rawPost.message ?? ''
    if (/\B@(all|channel|here)\b/i.test(text)) return true
    const escaped = me.username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`\\B@${escaped}\\b`, 'i').test(text)
  }

  function parseIdList(raw: unknown): string[] | null {
    if (typeof raw !== 'string') return null
    try {
      const list = JSON.parse(raw)
      return Array.isArray(list) ? list.map(String) : null
    } catch {
      return null
    }
  }

  async function isFollowingThread(rootId: string, followersRaw: unknown): Promise<boolean> {
    if (!me) return false
    if (unfollowed[rootId]) return false
    // The server's followers list is the truth when it comes (collapsed threads on).
    const followers = parseIdList(followersRaw)
    if (followers) return followers.includes(me.id)
    if (myThreadRoots.has(rootId)) return true
    let authorId = rootAuthorById.get(rootId)
    if (!authorId && token) {
      authorId = await client.getPostAuthorId(serverUrl, token, rootId).catch(() => '')
      if (authorId) rootAuthorById.set(rootId, authorId)
    }
    if (authorId === me.id) return true
    // A thread I replied in before this worker started: look for my posts in it.
    let participated = participatedRoots.get(rootId)
    if (participated === undefined && token) {
      const meId = me.id
      const thread = await client.getThread(serverUrl, token, rootId).catch(() => null)
      if (thread) {
        participated = Object.values(thread.posts).some((p) => p.userId === meId)
        participatedRoots.set(rootId, participated)
      }
    }
    if (participated) myThreadRoots.add(rootId)
    return Boolean(participated)
  }

  /** Where a message was written, as a notification title: the DM partner or the channel, in lowercase. */
  function whereOf(c: { isDm: boolean; senderName: string; channelDisplay: string }): string {
    return (c.isDm ? c.senderName : `#${c.channelDisplay || 'chat'}`).toLowerCase()
  }

  /** Shows a desktop notification; logs when Orca refuses or does not deliver it. */
  async function showNotification(title: string, body: string): Promise<{ delivered: boolean; error?: string }> {
    try {
      const res = await orcaApi!.host.call('notifications.show', { title, body })
      if (!res.delivered) orcaApi?.log(`notification not delivered: ${title}`)
      return { delivered: res.delivered }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      orcaApi?.log(`notification failed: ${error}`)
      return { delivered: false, error }
    }
  }

  type NotifyCandidate = {
    post: MmPost
    channel: MmChannel | undefined
    isDm: boolean
    isMention: boolean
    isFollowedReply: boolean
    senderName: string
    channelDisplay: string
  }

  /** Why this post gets no notification, or null when it gets one. */
  function skipReason(c: NotifyCandidate): string | null {
    if (notifyMode === 'mute') return 'Notifications are off in the plugin settings'
    if (c.post.rootId && unfollowed[c.post.rootId] && !c.isDm && !c.isMention) {
      return 'You stopped following this thread'
    }
    // Replies in threads I take part in always notify, also in muted channels.
    if (c.isFollowedReply) return null
    if (c.channel?.muted) return 'The channel is muted'
    if (notifyMode === 'all') return null
    if (notifyMode === 'mentions') {
      return c.isDm || c.isMention || c.isFollowedReply ? null : 'Not a DM, mention or my thread'
    }
    // 'server': the Mattermost profile and channel preferences decide.
    const channelLevel = c.channel?.desktopNotify
    const fromChannel = channelLevel === 'all' || channelLevel === 'mention' || channelLevel === 'none'
    const level = fromChannel ? channelLevel : myNotifyProps.desktop
    const where = fromChannel ? 'this channel' : 'the Mattermost profile'
    if (level === 'none') return `Desktop notifications are off for ${where}`
    if (level === 'all') return null
    if (c.isDm || c.isMention) return null
    return `Only mentions notify in ${where}`
  }

  function setUnfollowed(rootId: string, thread: FollowedThread | null): void {
    const { [rootId]: _drop, ...rest } = unfollowed
    unfollowed = thread ? { ...rest, [rootId]: thread } : rest
    void orcaApi?.storage.set(prefix + 'unfollowed', unfollowed).catch(() => undefined)
  }

  function logNotify(entry: Omit<NotifyLogEntry, 'at'>): void {
    notifyLog = [{ at: Date.now(), ...entry }, ...notifyLog].slice(0, NOTIFY_LOG_MAX)
    notifyLogDirty = true
    orcaApi?.panels.post('mm.notifyLogChanged', { entries: notifyLog })
  }

  function markHandled(postId: string): void {
    handledPosts.add(postId)
    if (handledPosts.size > 2_000) handledPosts.delete(handledPosts.values().next().value as string)
  }

  function clip(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`
  }

  /** Shows a message inside Orca: in the status bar for a minute, and as a toast in open panels. */
  function announce(
    title: string,
    body: string,
    target: { channelId: string; rootId: string; postId?: string; userId?: string },
    urgent: boolean
  ): void {
    lastTarget = { channelId: target.channelId, rootId: target.rootId }
    flash = {
      text: clip(`${title} · ${body}`, 64),
      tooltip: clip(`${title}\n${body}`, 220) + '\nClick to open',
      tone: urgent ? 'warning' : 'accent',
    }
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => {
      flash = null
      void updateStatusBar()
    }, timing.flashMs)
    void updateStatusBar()
    orcaApi?.panels.post('mm.toast', {
      title,
      text: body,
      channelId: target.channelId,
      rootId: target.rootId,
      postId: target.postId ?? '',
      userId: target.userId ?? '',
      urgent,
    })
  }

  /** The status bar press: shows the panel, which then opens the newest message. */
  async function openFromStatusBar(): Promise<void> {
    if (ringer.state().incoming || ringer.state().outgoing) {
      await revealPanel()
      return
    }
    const oldest = waitingRepeats()[0]
    pendingOpen = flash ? lastTarget : oldest ? { channelId: oldest.item.channelId, rootId: oldest.item.rootId } : null
    flash = null
    void updateStatusBar()
    openRequestedAt = Date.now()
    await revealPanel()
    // A panel that is already open opens the message now; a new one asks at start.
    orcaApi?.panels.post('mm.openTarget', {})
  }

  /** Orca command: shows the panel with the call picker. */
  async function openCallPicker(): Promise<void> {
    if (!callsGateway) throw new Error('Configure a trusted calls gateway in plugin settings first.')
    callPickerRequestedAt = Date.now()
    await revealPanel()
    orcaApi?.panels.post('mm.callPicker', {})
  }

  async function revealPanel(): Promise<void> {
    const run = deps.linearRun ?? defaultLinearRun
    if (!pluginKey) {
      const res = await run(['plugin', 'list'])
      const list = (res.plugins ?? []) as { pluginKey?: string }[]
      pluginKey = list.map((p) => p.pluginKey ?? '').find((k) => k === 'mattermost' || k.endsWith('.mattermost')) ?? null
    }
    if (!pluginKey) throw new Error('Mattermost plugin not found in Orca')
    await run(['plugin', 'open', pluginKey])
  }

  /** Shows (or holds for focus) one post's notification and writes the outcome to the log. */
  async function deliver(c: NotifyCandidate, note = ''): Promise<void> {
    const where = whereOf(c)
    const title = c.post.rootId ? `${where} › thread` : where
    const preview = notificationText(c.post)
    const body = c.isDm ? preview : `${c.senderName}: ${preview}`
    const ref = { channelId: c.post.channelId, postId: c.post.id, rootId: c.post.rootId }
    if (focusActive() && !c.isDm) {
      // Focus: hold it for the digest; DMs still come through.
      held.push({ who: c.senderName, where: whereOf(c), text: preview })
      broadcastState()
      logNotify({ outcome: 'held', title, text: body, reason: 'Focus is on; it comes in the digest', ...ref })
      return
    }
    announce(title, body, { ...ref, userId: c.post.userId }, c.isDm || c.isMention)
    const res = await showNotification(title, body)
    logNotify({
      outcome: res.delivered ? 'shown' : 'failed',
      title,
      text: body,
      reason: res.delivered ? note : `Orca did not show it${res.error ? `: ${res.error}` : ''}`,
      ...ref,
    })
    if (c.isDm || c.isMention) startRepeats(c, title, body)
  }

  /** Starts the escalation for a DM or mention; a newer message in the same DM keeps its schedule. */
  function startRepeats(c: NotifyCandidate, title: string, body: string): void {
    const key = inboxKey(c.isDm ? 'dm' : 'mention', c.post)
    const prev = repeats.get(key)
    repeats.set(
      key,
      prev
        ? { ...prev, title, body }
        : { stage: 0, due: Date.now() + timing.repeatGapsMs[0], since: c.post.createAt || Date.now(), title, body, isDm: c.isDm }
    )
    repeatsDirty = true
    void updateStatusBar()
  }

  function ago(ms: number): string {
    const m = Math.max(1, Math.round(ms / 60_000))
    if (m < 60) return `${m} min`
    const h = Math.round(m / 60)
    return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`
  }

  function isQuietHour(now: number): boolean {
    const q = timing.quietHours
    if (!q) return false
    const h = new Date(now).getHours()
    return q[0] <= q[1] ? h >= q[0] && h < q[1] : h >= q[0] || h < q[1]
  }

  /** DMs and mentions that still wait for me, oldest first; drops the ones read, done or snoozed. */
  function waitingRepeats(now = Date.now()): { key: string; r: Repeat; item: InboxItem }[] {
    if (!inboxReady) return []
    const out: { key: string; r: Repeat; item: InboxItem }[] = []
    for (const [key, r] of repeats) {
      const item = inbox.get(key)
      // A snoozed card has its own reminder.
      if (!item || snoozes[key] > now) {
        repeats.delete(key)
        repeatsDirty = true
        continue
      }
      out.push({ key, r, item })
    }
    return out.sort((a, b) => a.r.since - b.r.since)
  }

  /** Repeats unanswered DMs and mentions with growing gaps until they are read; one notification for all that fall due. */
  function checkRepeats(): void {
    const now = Date.now()
    if (isQuietHour(now)) return
    const due = waitingRepeats(now).filter(({ r }) => r.due <= now && !(focusActive() && !r.isDm))
    if (!due.length) return
    const gaps = timing.repeatGapsMs
    for (const { r } of due) {
      r.stage += 1
      r.due = now + gaps[Math.min(r.stage, gaps.length - 1)]
    }
    repeatsDirty = true
    const first = due[0]
    const title = due.length === 1 ? `🔁 ${first.r.title}` : `🔁 ${due.length} messages still unanswered`
    const body =
      due.length === 1
        ? `Waiting ${ago(now - first.r.since)}: ${first.r.body}`
        : due.map(({ r }) => `${r.title} · ${ago(now - r.since)}`).join(', ')
    const ref = { channelId: first.item.channelId, rootId: first.item.rootId, postId: first.item.post.id }
    announce(title, body, { ...ref, userId: first.item.post.userId }, true)
    void showNotification(title, clip(body, 200)).then((res) =>
      logNotify({
        outcome: res.delivered ? 'shown' : 'failed',
        title,
        text: body,
        reason: res.delivered
          ? due.length === 1
            ? `Repeat ${first.r.stage}: no answer for ${ago(now - first.r.since)}`
            : `${due.length} repeats fell due together`
          : 'Orca did not show the repeat',
        ...ref,
      })
    )
  }

  /** Notifies about posts that came while the socket was down; skips what was handled live. */
  async function catchUp(found: { kind: 'dm' | 'mention' | 'thread'; post: MmPost; channel: MmChannel | undefined }[], since: number): Promise<void> {
    if (!me) return
    const seen = new Set<string>()
    const fresh = found.filter((f) => {
      if (f.post.userId === me!.id || f.post.createAt <= since - CATCH_UP_MARGIN_MS || handledPosts.has(f.post.id)) return false
      // A DM or mention that is also a thread reply notifies once.
      if (seen.has(f.post.id)) return false
      seen.add(f.post.id)
      return true
    })
    if (!fresh.length) return
    await resolveMissingUsers(fresh.map((f) => f.post.userId))
    const toShow: NotifyCandidate[] = []
    for (const f of fresh) {
      markHandled(f.post.id)
      const author = usersById.get(f.post.userId)
      const c: NotifyCandidate = {
        post: f.post,
        channel: f.channel,
        isDm: f.kind === 'dm',
        isMention: f.kind === 'mention',
        isFollowedReply: f.kind === 'thread',
        senderName: author?.displayName || author?.username || 'Mattermost',
        channelDisplay: f.channel?.displayName ?? '',
      }
      const reason = skipReason(c)
      if (reason) {
        logNotify({ outcome: 'skipped', title: whereOf(c), text: notificationText(f.post), reason: `${reason} (missed while offline)`, channelId: f.post.channelId, postId: f.post.id, rootId: f.post.rootId })
      } else {
        toShow.push(c)
      }
    }
    if (toShow.length <= 3) {
      for (const c of toShow) await deliver(c, 'Missed while offline')
      return
    }
    const byWhere = new Map<string, number>()
    for (const c of toShow) {
      const where = whereOf(c)
      byWhere.set(where, (byWhere.get(where) ?? 0) + 1)
    }
    for (const c of toShow) {
      if (!c.isDm && !c.isMention) continue
      const where = whereOf(c)
      const preview = notificationText(c.post)
      startRepeats(c, c.post.rootId ? `${where} › thread` : where, c.isDm ? preview : `${c.senderName}: ${preview}`)
    }
    const title = `Missed while offline: ${toShow.length} messages`
    const first = toShow[0].post
    const body = [...byWhere.entries()].sort((a, b) => b[1] - a[1]).map(([w, n]) => `${w}: ${n}`).join(' · ').slice(0, 200)
    announce(title, body, { channelId: first.channelId, rootId: first.rootId, postId: first.id, userId: first.userId }, true)
    const res = await showNotification(title, body)
    logNotify({ outcome: res.delivered ? 'shown' : 'failed', title, text: body, reason: res.delivered ? 'One summary instead of many' : 'Orca did not show it' })
  }

  /** Drops the socket and connects again; remembers the gap for a catch-up. */
  function restartSocket(reason: string): void {
    if (stopped || !token) return
    orcaApi?.log(reason)
    logNotify({ outcome: 'event', title: 'Connection', text: reason })
    if (wsLive) {
      catchUpSince ??= lastLiveAt
      lostAt = lastLiveAt
    }
    wsLive = false
    closeSocket()
    reconnectAttempt = 0
    scheduleReconnect()
  }

  /** Every few seconds: wake and dead-socket detection, repeats, persistence. */
  function healthTick(): void {
    const now = Date.now()
    const gap = lastTickAt ? now - lastTickAt : 0
    lastTickAt = now
    if (gap > timing.wakeGapMs) {
      restartSocket(`The Mac woke up (no timer for ${Math.round(gap / 1000)} s); reconnecting`)
    } else if (ws && lastWsMessageAt && now - lastWsMessageAt > timing.silentMs) {
      restartSocket(`No data from the server for ${Math.round((now - lastWsMessageAt) / 1000)} s; reconnecting`)
    }
    checkRepeats()
    if (now - lastPersistAt > 60_000) {
      lastPersistAt = now
      persistReliability()
    }
  }

  function persistReliability(): void {
    if (!prefix) return
    if (lastLiveAt) void orcaApi?.storage.set(prefix + 'lastLiveAt', lastLiveAt).catch(() => undefined)
    if (repeatsDirty) {
      repeatsDirty = false
      void orcaApi?.storage.set(prefix + 'repeats', Object.fromEntries(repeats)).catch(() => undefined)
    }
    if (notifyLogDirty) {
      notifyLogDirty = false
      void orcaApi?.storage.set(prefix + 'notifyLog', notifyLog).catch(() => undefined)
    }
  }

  async function handleWsMessage(rawData: string): Promise<void> {
    const epoch = sessionEpoch
    let msg: {
      event?: string
      data?: Record<string, unknown>
      broadcast?: { channel_id?: string; user_id?: string }
    }
    try {
      msg = JSON.parse(rawData)
    } catch {
      return
    }

    if (msg.event === 'hello') {
      // After a reconnect, open panels reload what they show: posts sent while offline were missed.
      if (socketHelloSeen) orcaApi?.panels.post('mm.resync', {})
      socketHelloSeen = true
      wsLive = true
      lastLiveAt = Date.now()
      // Short drops (the load balancer recycles sockets) are routine; log only real gaps.
      if (lostAt && lastLiveAt - lostAt > 15_000) {
        const mins = Math.max(1, Math.round((lastLiveAt - lostAt) / 60_000))
        logNotify({ outcome: 'event', title: 'Connection', text: `Back online after ${mins} min; checked missed messages` })
      }
      lostAt = 0
      // The inbox load after this refresh notifies about posts missed during the gap.
      if (catchUpSince !== null) {
        void refreshTeamsAndChannels(selectedTeamId ?? undefined).catch(() => undefined)
      }
      reconnectAttempt = 0
      if (offlineGraceTimer) {
        clearTimeout(offlineGraceTimer)
        offlineGraceTimer = null
      }
      if (status !== 'online') {
        status = 'online'
        lastError = null
        broadcastState()
      }
      return
    }

    if (msg.event === 'posted' && msg.data?.post) {
      let rawPost: Record<string, unknown>
      try {
        rawPost = JSON.parse(String(msg.data.post))
      } catch {
        return
      }
      const post = mapPost(rawPost as Parameters<typeof mapPost>[0])
      await resolveMissingUsers([post.userId])
      if (epoch !== sessionEpoch) return
      const author = usersById.get(post.userId) ?? null

      const channelType = String(msg.data.channel_type ?? '')
      const channelDisplay = String(msg.data.channel_display_name ?? '')
      const senderName = String(msg.data.sender_name ?? '').replace(/^@/, '') || author?.displayName || 'Mattermost'
      const isSelf = me?.id === post.userId
      const props = rawPost.props as Record<string, unknown> | undefined
      if (isSelf && !props?.from_webhook && !props?.orca_bot_reply && !props?.override_username && !props?.[CALL_PROP] &&
          !props?.orca_generated && !rawPost.delete_at) {
        mentions.posted(post)
      }
      const isDm = channelType === 'D' || channelType === 'G'
      const isMention = isMentionForMe(
        { message: post.message, user_id: post.userId },
        typeof msg.data.mentions === 'string' ? msg.data.mentions : undefined
      )
      const call = readCallProp((rawPost as { props?: unknown }).props)
      const ringing =
        !!me && !!callsGateway && !!call && INVITE.test(call.invite) &&
        call.url === `${callsGateway}/j/${call.invite}` &&
        ringer.onPost(
          { ...post, props: (rawPost as { props?: unknown }).props },
          me.id,
          senderName,
          channelType === 'G' ? channelDisplay : ''
        )

      if (post.rootId && isSelf) {
        myThreadRoots.add(post.rootId)
        // Replying follows the thread again on the server.
        if (unfollowed[post.rootId]) setUnfollowed(post.rootId, null)
      }
      if (!post.rootId) rootAuthorById.set(post.id, post.userId)

      const existing = channelsById.get(post.channelId)
      // A thread reply counts as seen only while that thread is open in the panel.
      const isActivelyViewing =
        panelVisible && viewingChannelId === post.channelId && (!post.rootId || viewingRootId === post.rootId)
      previews.set(post.channelId, { userId: post.userId, text: previewText(post), at: post.createAt })
      // A reply I see live in the open thread is read: tell the server, or the Threads tab calls it new.
      if (!isSelf && isActivelyViewing && post.rootId) markThreadSeenSoon(post.rootId)
      if (existing) {
        existing.lastPostAt = Math.max(existing.lastPostAt, post.createAt)
        // A thread reply is counted on the Threads tab, not in its channel (collapsed threads).
        if (!isSelf && !isActivelyViewing && !post.rootId) {
          existing.unreadCount += 1
          if (isDm || isMention) {
            existing.mentionCount += 1
          }
        }
      }

      orcaApi?.panels.post('mm.postCreated', {
        post,
        author,
        channelId: post.channelId,
      })

      if (!isSelf) {
        const isFollowedReply = post.rootId
          ? await isFollowingThread(post.rootId, msg.data.followers)
          : false
        if (epoch !== sessionEpoch) return
        const inboxKind = isDm ? 'dm' : isMention ? 'mention' : isFollowedReply ? 'thread' : null
        if (!isActivelyViewing) {
          // A DM or a mention in a thread I follow is also a card on the Threads tab.
          const added = Boolean(inboxKind && inbox.add(inboxKind, post, existing))
          const addedThread = isFollowedReply && inboxKind !== 'thread' && inbox.add('thread', post, existing)
          if (added || addedThread) publishInbox()
        }
        markHandled(post.id)
        const candidate: NotifyCandidate = { post, channel: existing, isDm, isMention, isFollowedReply, senderName, channelDisplay }
        const reason = ringing ? 'Shown as an incoming call' : skipReason(candidate)
        // Reading the channel in the panel right now: no notification. A visible panel in a
        // window you left does not count.
        const reading = isActivelyViewing && panelFocused
        if (!reason && !reading) {
          void deliver(candidate)
        } else if (inboxKind) {
          logNotify({
            outcome: 'skipped',
            title: whereOf({ isDm, senderName, channelDisplay }),
            text: notificationText(post),
            reason: reason ?? 'You were reading this channel',
            channelId: post.channelId,
            postId: post.id,
            rootId: post.rootId,
          })
        }
        void updateStatusBar()
      }
      if (existing) {
        orcaApi?.panels.post('mm.channelChanged', { channel: channelOut(existing) })
      } else {
        // A channel this worker does not know yet, such as a new DM: reload the list.
        scheduleChannelsRefresh()
      }
      return
    }

    if (msg.event === 'post_edited' && msg.data?.post) {
      try {
        const post = mapPost(JSON.parse(String(msg.data.post)))
        ringer.onPostEdited(post.id)
        await resolveMissingUsers([post.userId])
        if (epoch !== sessionEpoch) return
        orcaApi?.panels.post('mm.postUpdated', {
          post,
          author: usersById.get(post.userId) ?? null,
        })
      } catch {
        // ignore malformed payload
      }
      return
    }

    if (msg.event === 'post_deleted' && msg.data?.post) {
      try {
        const raw = JSON.parse(String(msg.data.post)) as { id?: string; channel_id?: string }
        if (raw.id && raw.channel_id) {
          orcaApi?.panels.post('mm.postDeleted', { postId: raw.id, channelId: raw.channel_id })
        }
      } catch {
        // ignore
      }
      return
    }

    // A channel read on any device (this one, the phone, a browser). Mattermost 11 sends
    // multiple_channels_viewed with {channel_times}; older servers sent channel_viewed.
    if ((msg.event === 'multiple_channels_viewed' || msg.event === 'channel_viewed') && msg.data) {
      const times: Record<string, number> =
        msg.data.channel_times && typeof msg.data.channel_times === 'object'
          ? (msg.data.channel_times as Record<string, number>)
          : typeof msg.data.channel_id === 'string'
            ? { [msg.data.channel_id]: Date.now() }
            : {}
      let inboxChanged = false
      for (const [channelId, viewedAt] of Object.entries(times)) {
        const ch = channelsById.get(channelId)
        if (ch) {
          ch.unreadCount = 0
          ch.mentionCount = 0
          ch.lastViewedAt = Math.max(ch.lastViewedAt, Number(viewedAt) || 0)
          orcaApi?.panels.post('mm.channelChanged', { channel: channelOut(ch) })
        }
        if (inbox.removeChannel(channelId, Number(viewedAt) || Infinity)) inboxChanged = true
      }
      broadcastState()
      if (inboxChanged) publishInbox()
      return
    }

    if (msg.event === 'thread_follow_changed' && typeof msg.data?.thread_id === 'string') {
      if (msg.data.state === true && unfollowed[msg.data.thread_id]) setUnfollowed(msg.data.thread_id, null)
      return
    }

    if (msg.event === 'thread_read_changed' && typeof msg.data?.thread_id === 'string') {
      serverUnreadThreads.delete(msg.data.thread_id)
      clearThreadCards(msg.data.thread_id)
      return
    }

    if ((msg.event === 'reaction_added' || msg.event === 'reaction_removed') && msg.data?.reaction) {
      try {
        const raw = JSON.parse(String(msg.data.reaction)) as RawReaction
        if (raw.post_id && msg.event === 'reaction_added') ringer.onReaction(raw.post_id, raw.user_id, raw.emoji_name)
        if (raw.post_id) {
          orcaApi?.panels.post('mm.reactionChanged', {
            postId: raw.post_id,
            channelId: msg.broadcast?.channel_id ?? '',
            reaction: mapReaction(raw),
            added: msg.event === 'reaction_added',
          })
        }
      } catch {
        // ignore malformed payload
      }
      return
    }

    if (msg.event === 'status_change' && typeof msg.data?.user_id === 'string') {
      orcaApi?.panels.post('mm.statusChanged', {
        userId: msg.data.user_id,
        status: String(msg.data.status ?? 'offline'),
      })
      return
    }

    if (msg.event === 'user_updated' && me) {
      const raw = msg.data?.user as { id?: string; notify_props?: Record<string, string> } | undefined
      if (raw?.id === me.id) myNotifyProps = mapNotifyProps(raw.notify_props)
      return
    }

    const aboutMe = msg.data?.user_id === me?.id || (!msg.data?.user_id && msg.broadcast?.user_id === me?.id)
    if (
      msg.event === 'channel_member_updated' ||
      msg.event === 'channel_created' ||
      msg.event === 'channel_updated' ||
      msg.event === 'channel_converted' ||
      msg.event === 'channel_deleted' ||
      msg.event === 'channel_restored' ||
      msg.event === 'direct_added' ||
      msg.event === 'group_added' ||
      ((msg.event === 'user_added' || msg.event === 'user_removed') && aboutMe) ||
      ((msg.event === 'preferences_changed' || msg.event === 'preferences_deleted') && preferencesTouchList(msg.data?.preferences)) ||
      msg.event?.startsWith('sidebar_category_')
    ) {
      scheduleChannelsRefresh()
      return
    }

    if (msg.event === 'typing' && msg.broadcast?.channel_id && msg.broadcast?.user_id) {
      if (msg.broadcast.user_id === me?.id) return
      const uid = msg.broadcast.user_id
      await resolveMissingUsers([uid])
      const user = usersById.get(uid)
      orcaApi?.panels.post('mm.typing', {
        channelId: msg.broadcast.channel_id,
        userId: uid,
        displayName: user?.displayName || user?.username || 'Someone',
        ...(typeof msg.data?.parent_id === 'string' && msg.data.parent_id
          ? { parentId: msg.data.parent_id }
          : {}),
      })
    }
  }

  function scheduleReconnect(): void {
    if (stopped || !token) return
    if (reconnectTimer) return
    const delay = timing.reconnectDelaysMs[Math.min(reconnectAttempt, timing.reconnectDelaysMs.length - 1)]
    reconnectAttempt += 1

    // Wait 5s before flashing warning in status bar so routine 60s ALB recycles stay quiet.
    if (!offlineGraceTimer && status === 'online') {
      offlineGraceTimer = setTimeout(() => {
        offlineGraceTimer = null
        if (status !== 'online' && token) {
          status = 'reconnecting'
          broadcastState()
        }
      }, OFFLINE_BANNER_GRACE_MS)
    }

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connectSocket()
      void refreshTeamsAndChannels().catch((err) => {
        if (err instanceof MmApiError && err.status === 401) {
          void handleUnauthorized('channel refresh')
        }
      })
    }, delay)
  }

  function connectSocket(): void {
    closeSocket()
    if (stopped || !token) return
    const wsUrl = serverUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:') + '/api/v4/websocket'
    const currentWs = makeWs(wsUrl)
    ws = currentWs
    wsLive = false
    lastWsMessageAt = Date.now()

    currentWs.addEventListener('open', () => {
      if (ws !== currentWs || !token) return
      currentWs.send(
        JSON.stringify({
          seq: wsSeq++,
          action: 'authentication_challenge',
          data: { token },
        })
      )
      pingTimer = setInterval(() => {
        if (ws === currentWs && currentWs.readyState === 1) {
          currentWs.send(JSON.stringify({ seq: wsSeq++, action: 'ping' }))
        }
      }, timing.pingMs)
    })

    currentWs.addEventListener('message', (event: unknown) => {
      if (ws !== currentWs) return
      lastWsMessageAt = Date.now()
      if (wsLive) lastLiveAt = lastWsMessageAt
      const payload = (event as { data?: unknown })?.data
      if (typeof payload === 'string') {
        void handleWsMessage(payload)
      }
    })

    currentWs.addEventListener('close', () => {
      if (ws !== currentWs) return
      if (wsLive) {
        catchUpSince ??= lastLiveAt
        lostAt = lastLiveAt
      }
      wsLive = false
      clearTimers()
      ws = null
      scheduleReconnect()
    })

    currentWs.addEventListener('error', () => {
      // close event handles reconnect
    })
  }

  function resetAccount() {
    sessionEpoch++
    persistReliability()
    prefix = ''
    void bridge.selectAccount('')
    void mentions.selectAccount('')
    if (flashTimer) clearTimeout(flashTimer)
    if (channelsRefreshTimer) clearTimeout(channelsRefreshTimer)
    channelsRefreshTimer = null
    flash = null
    lastTarget = pendingOpen = null
    lastLiveAt = lostAt = openRequestedAt = callPickerRequestedAt = 0
    catchUpSince = selectedTeamId = viewingRootId = viewingChannelId = null
    notifyLog = []
    notifyLogDirty = false
    lastInboxSent = ''
    hiddenDms.clear()
    snoozes = {}
    unfollowed = {}
    for (const entry of fileCache.values()) clearTimeout(entry.timer)
    callsGateway = ''
    ringer.reset()
    closeSocket()
    token = null
    me = null
    teams = []
    socketHelloSeen = false
    channelsById.clear()
    categoriesByTeam.clear()
    previews.clear()
    inbox.clear()
    for (const timer of threadSeenTimers.values()) clearTimeout(timer)
    threadSeenTimers.clear()
    held.length = 0
    rootAuthorById.clear()
    handledPosts.clear()
    serverUnreadThreads.clear()
    fileCache.clear()
    uploads.clear()
    repeats.clear()
    repeatsDirty = false
    inboxReady = false
    usersById.clear()
    myThreadRoots.clear()
    participatedRoots.clear()
  }

  async function restoreAccount(server: string, user: MmUser, resume = false) {
    const owner = accountPrefix(server, user.id)
    const storage = orcaApi!.storage
    const [storedTeam, storedLive, storedLog, storedRepeats, snoozed, stoppedFollowing] = await Promise.all(
      [STORAGE_SELECTED_TEAM, 'lastLiveAt', 'notifyLog', 'repeats', 'snoozes', 'unfollowed']
        .map(key => storage.get(owner + key).catch(() => null))
    )
    await Promise.all([bridge.selectAccount(owner), mentions.selectAccount(owner, resume)])
    prefix = owner
    if (typeof storedTeam === 'string') selectedTeamId = storedTeam
    if (snoozed && typeof snoozed === 'object' && !Array.isArray(snoozed)) snoozes = snoozed as Record<string, number>
    if (stoppedFollowing && typeof stoppedFollowing === 'object' && !Array.isArray(stoppedFollowing)) {
      unfollowed = stoppedFollowing as Record<string, FollowedThread>
    }
    if (Array.isArray(storedLog)) notifyLog = (storedLog as NotifyLogEntry[]).slice(0, NOTIFY_LOG_MAX)
    if (storedRepeats && typeof storedRepeats === 'object' && !Array.isArray(storedRepeats)) {
      repeats = new Map(
        Object.entries(storedRepeats as Record<string, Repeat>).filter(([, r]) => typeof r?.due === 'number' && typeof r.since === 'number')
      )
    }
    // Orca was closed or reloaded: notify about what came in since the last live moment.
    if (typeof storedLive === 'number' && storedLive > 0) {
      lastLiveAt = storedLive
      catchUpSince = storedLive
    }
  }

  async function bootstrapFromStoredSession(): Promise<void> {
    if (!orcaApi) return
    const allSettings: Record<string, unknown> = await orcaApi.settings.get().catch(() => ({}))
    if (typeof allSettings.serverUrl === 'string' && allSettings.serverUrl.trim()) {
      try {
        serverUrl = normalizeServerUrl(allSettings.serverUrl)
      } catch {
        serverUrl = DEFAULT_SERVER_URL
      }
    }
    focusAuto = (allSettings as Record<string, unknown>).focusWithAgents === true
    if (NOTIFY_MODES.includes(allSettings.notifyMode as NotifyMode)) {
      notifyMode = allSettings.notifyMode as NotifyMode
    }
    // Right after a (re)load Orca can refuse secrets for a moment ("not enabled with current
    // consent"). Retry instead of treating that as "no saved session".
    let savedToken: string | null = null
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        savedToken = await orcaApi.secrets.get(SECRET_TOKEN_KEY)
        break
      } catch (err) {
        orcaApi.log(`secrets.get failed (try ${attempt + 1}): ${err instanceof Error ? err.message : err}`)
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)))
      }
    }
    // Legacy tokens have no server binding. Never guess where to send them.
    if (savedToken) {
      try {
        const saved = JSON.parse(savedToken)
        savedToken = serverUrl && saved.server === serverUrl && typeof saved.token === 'string' ? saved.token : null
      } catch {
        savedToken = null
      }
      if (!savedToken) lastError = 'Sign in again to bind your session to this server.'
    }
    if (!savedToken) {
      status = 'logged_out'
      broadcastState()
      return
    }

    callsGateway = trustedGateway(allSettings, serverUrl)
    token = savedToken
    status = 'connecting'
    broadcastState()

    try {
      const profile = await client.getMe(serverUrl, token)
      await restoreAccount(serverUrl, profile.user, true)
      me = profile.user
      myNotifyProps = profile.notifyProps
      usersById.set(me.id, me)
      await refreshTeamsAndChannels()
      status = 'online'
      lastError = null
      connectSocket()
      broadcastState()
    } catch (err) {
      if (err instanceof MmApiError && err.status === 401) {
        await handleUnauthorized('startup')
      } else {
        status = 'reconnecting'
        lastError = err instanceof Error ? err.message : 'Connection error'
        broadcastState()
        scheduleReconnect()
      }
    }
  }

  async function withAuth<T>(fn: (authToken: string, currentMe: MmUser) => Promise<T>): Promise<T> {
    if (!token || !me) {
      throw Object.assign(new Error('Sign-in required'), { code: 'not_permitted' })
    }
    const epoch = sessionEpoch
    try {
      const result = await fn(token, me)
      if (epoch !== sessionEpoch) throw new Error('Account changed')
      return result
    } catch (err) {
      if (epoch !== sessionEpoch) throw new Error('Account changed')
      if (err instanceof MmApiError && err.status === 401) {
        await handleUnauthorized(err.message)
      }
      throw err
    }
  }

  let signingIn = false
  let startup: Promise<void>

  function register(orca: OrcaWorkerApi): void {
    orcaApi = orca
    stopped = false

    orca.panels.handle('mm.state', async () => snapshot())

    orca.panels.handle('mm.setupChecks', async () => {
      const check = deps.cliReady ?? cliReady
      const url = callsGateway
      const [github, claude, linearReady, project, gateway] = await Promise.all([
        check('gh', ['auth', 'status', '--active', '--hostname', 'github.com']).catch(() => false),
        check('claude', ['auth', 'status']).catch(() => false),
        linear.teams().then(teams => teams.length > 0).catch(() => false),
        orca.host.call('project.list', {}).then(({ projects }) =>
          projects.some(p => p.kind === 'git' && !p.hidden)).catch(() => false),
        url ? (deps.fetchImpl ?? fetch)(url + '/healthz', {
          redirect: 'error', signal: AbortSignal.timeout(5000),
        }).then(async res => res.ok && (await res.json()).ok === true).catch(() => false) : false,
      ])
      return { github, claude, linear: linearReady, project, gateway: gateway && url === callsGateway }
    })

    orca.panels.handle('mm.login', async (input) => {
      await startup
      if (signingIn) throw new Error('Sign-in in progress')
      if (me) throw new Error('Sign out before changing accounts')
      let normalizedUrl: string
      try {
        normalizedUrl = normalizeServerUrl(input.serverUrl)
      } catch (err) {
        return {
          ok: false as const,
          mfaRequired: false,
          error: err instanceof Error ? err.message : 'Invalid server URL',
        }
      }

      try {
        signingIn = true
        const result = await client.login(
          normalizedUrl,
          input.loginId.trim(),
          input.password,
          input.mfaToken
        )
        await restoreAccount(normalizedUrl, result.user)
        callsGateway = trustedGateway(await orca.settings.get().catch(() => ({})), normalizedUrl)
        serverUrl = normalizedUrl
        token = result.token
        me = result.user
        myNotifyProps = result.notifyProps
        lastError = null
        usersById.set(me.id, me)
        channelsById.clear()

        await orca.secrets.set(SECRET_TOKEN_KEY, JSON.stringify({ server: serverUrl, token: result.token }))
        await orca.settings.set('serverUrl', serverUrl)
        await refreshTeamsAndChannels()
        status = 'online'
        connectSocket()
        broadcastState()
        return { ok: true as const, state: snapshot() }
      } catch (err) {
        if (prefix) {
          resetAccount()
          status = 'logged_out'
          await orca.secrets.delete(SECRET_TOKEN_KEY).catch(() => undefined)
        }
        const apiErr = err instanceof MmApiError ? err : null
        const mfaRequired = Boolean(
          apiErr && (apiErr.errorId.includes('mfa') || /mfa/i.test(apiErr.message))
        )
        return {
          ok: false as const,
          mfaRequired,
          error: err instanceof Error ? err.message : 'Sign-in failed',
        }
      } finally {
        signingIn = false
      }
    })

    orca.panels.handle('mm.logout', async () => {
      await startup
      const oldServer = serverUrl
      const oldToken = token
      resetAccount()
      status = 'logged_out'
      lastError = null
      await orca.secrets.delete(SECRET_TOKEN_KEY).catch(() => undefined)
      if (oldToken) {
        await client.logout(oldServer, oldToken).catch(() => undefined)
      }
      broadcastState()
      return { ok: true as const }
    })

    orca.panels.handle('mm.setFocus', async ({ manual, auto }) => {
      const was = focusActive()
      if (typeof manual === 'boolean') focusManual = manual
      if (typeof auto === 'boolean') {
        focusAuto = auto
        await orca.settings.set('focusWithAgents', auto)
      }
      onFocusChanged(was)
      return snapshot()
    })

    orca.panels.handle('mm.setSettings', async (input) => {
      if (input.notifyMode && NOTIFY_MODES.includes(input.notifyMode)) {
        notifyMode = input.notifyMode
        await orca.settings.set('notifyMode', notifyMode)
      }
      broadcastState()
      return snapshot()
    })

    orca.panels.handle('mm.teams', async () =>
      withAuth(async () => {
        if (teams.length === 0) {
          teams = await client.getTeams(serverUrl, token!)
        }
        return { teams, selectedTeamId }
      })
    )

    orca.panels.handle('mm.channels', async ({ teamId, refresh }) =>
      withAuth(async () => {
        if (teamId !== selectedTeamId) {
          selectedTeamId = teamId
          await orca.storage.set(prefix + STORAGE_SELECTED_TEAM, teamId)
        }
        if (refresh || !Array.from(channelsById.values()).some((c) => c.teamId === teamId || c.type === 'D' || c.type === 'G')) {
          // The panel asked for this list: it needs no "reload" event.
          await refreshTeamsAndChannels(teamId, { notifyPanel: false })
        }
        const channels = Array.from(channelsById.values())
          .filter((c) => c.teamId === teamId || c.type === 'D' || c.type === 'G')
          // A closed DM comes back when it has something unread, as in Mattermost.
          .filter((c) => !isHiddenDm(c) || c.unreadCount > 0)
          .sort((a, b) => b.lastPostAt - a.lastPostAt)
        // Only DM partners and preview authors: the panel gets post authors with the posts.
        const ids = new Set<string>()
        for (const c of channels) {
          if (c.dmUserId) ids.add(c.dmUserId)
          const p = previews.get(c.id)
          if (p) ids.add(p.userId)
        }
        return {
          channels: channels.map(channelOut),
          categories: categoriesByTeam.get(teamId) ?? [],
          users: usersFor(ids),
        }
      })
    )

    orca.panels.handle('mm.channelAction', async ({ channelId, action, categoryId, name }) =>
      withAuth(async (authToken, currentMe) => {
        const ch = channelsById.get(channelId)
        if (!ch) throw Object.assign(new Error('Channel not found'), { code: 'invalid_params' })
        const teamId = selectedTeamId
        if (action === 'mute' || action === 'unmute') {
          await client.setChannelMuted(serverUrl, authToken, channelId, currentMe.id, action === 'mute')
          ch.muted = action === 'mute'
        } else if (action === 'move') {
          if (!teamId || !categoryId) throw Object.assign(new Error('No category'), { code: 'invalid_params' })
          await client.moveChannelToCategory(serverUrl, authToken, teamId, channelId, categoryId)
        } else if (action === 'newCategory') {
          if (!teamId || !name?.trim()) throw Object.assign(new Error('No category name'), { code: 'invalid_params' })
          const created = await client.createCategory(serverUrl, authToken, teamId, currentMe.id, name.trim().slice(0, 64))
          await client.moveChannelToCategory(serverUrl, authToken, teamId, channelId, created)
        } else if (action === 'hide') {
          if (ch.type !== 'D' && ch.type !== 'G') throw Object.assign(new Error('Only DMs can be closed'), { code: 'invalid_params' })
          const name = ch.type === 'D' ? ch.dmUserId ?? '' : ch.id
          await client.setDmShown(serverUrl, authToken, currentMe.id, ch.type === 'G', name, false)
          hiddenDms.add(name)
          if (ch.unreadCount > 0) await client.markChannelRead(serverUrl, authToken, channelId).catch(() => undefined)
          ch.unreadCount = 0
          ch.mentionCount = 0
        } else if (action === 'leave') {
          if (ch.type !== 'O' && ch.type !== 'P') throw Object.assign(new Error('Only channels can be left'), { code: 'invalid_params' })
          await client.leaveChannel(serverUrl, authToken, channelId, currentMe.id)
          channelsById.delete(channelId)
        }
        if ((action === 'hide' || action === 'leave') && inbox.removeChannel(channelId)) publishInbox()
        void updateStatusBar()
        if (teamId) await refreshTeamsAndChannels(teamId, { scanInbox: false, notifyPanel: false }).catch(() => undefined)
        return { ok: true as const }
      })
    )

    orca.panels.handle('mm.posts', async ({ channelId, before, perPage }) =>
      withAuth(async (authToken) => {
        const res = await client.getChannelPosts(serverUrl, authToken, channelId, { before, perPage, collapsed: true })
        const userIds = Object.values(res.posts).map((p) => p.userId)
        await resolveMissingUsers(userIds)
        const users: Record<string, MmUser> = {}
        for (const id of userIds) {
          const u = usersById.get(id)
          if (u) users[id] = u
        }
        return { ...res, users }
      })
    )

    orca.panels.handle('mm.thread', async ({ rootId }) =>
      withAuth(async (authToken) => {
        const res = await client.getThread(serverUrl, authToken, rootId)
        const hadCard = clearThreadCards(rootId)
        if (serverUnreadThreads.delete(rootId) || hadCard) void markThreadSeen(authToken, rootId)
        const userIds = Object.values(res.posts).map((p) => p.userId)
        await resolveMissingUsers(userIds)
        const users: Record<string, MmUser> = {}
        for (const id of userIds) {
          const u = usersById.get(id)
          if (u) users[id] = u
        }
        return { ...res, users }
      })
    )

    orca.panels.handle('mm.sendPost', async ({ channelId, message, rootId, fileIds }) =>
      withAuth(async (authToken) => {
        const post = await client.createPost(serverUrl, authToken, channelId, message, rootId, fileIds)
        if (rootId) myThreadRoots.add(rootId)
        return { post }
      })
    )

    orca.panels.handle('mm.startCall', async ({ channelId, title, rootId }) =>
      withAuth(async (authToken) => {
        const gateway = callsGateway
        if (!gateway) throw new Error('Calls are disabled for this server')
        const res = await fetch(`${gateway}/api/calls`, {
          redirect: 'error',
          method: 'POST',
          headers: { Authorization: `Bearer ${authToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ channelId, title }),
        })
        const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string }
        if (!res.ok || !data.url) throw new Error(data.error || `Could not start the call (${res.status})`)
        const invite = data.url.split('/j/')[1] ?? ''
        if (!INVITE.test(invite) || data.url !== `${gateway}/j/${invite}` || token !== authToken) {
          throw new Error('Invalid call link or session changed')
        }
        // Slack style: a call in a DM or group DM rings the others; a channel call does not.
        const channel = channelsById.get(channelId)
        let ring: string[] = []
        if (!rootId && channel?.type === 'D' && channel.dmUserId) ring = [channel.dmUserId]
        if (!rootId && channel?.type === 'G') {
          ring = (await client.getChannelMemberIds(serverUrl, authToken, channelId).catch(() => [])).filter((id) => id !== me?.id)
        }
        await resolveMissingUsers(ring)
        if (token !== authToken || gateway !== callsGateway) throw new Error('Session changed')
        const post = await client.createPost(serverUrl, authToken, channelId, callMessage(data.url, 'started'), rootId || undefined, undefined, {
          [CALL_PROP]: { invite, url: data.url, ring },
        })
        if (rootId) myThreadRoots.add(rootId)
        ringer.startOutgoing({
          postId: post.id,
          channelId,
          invite,
          url: data.url,
          ring: ring.map((id) => ({ userId: id, name: usersById.get(id)?.displayName ?? 'someone' })),
        })
        return { url: data.url }
      })
    )

    orca.panels.handle('mm.callState', async () => ringer.state())
    orca.panels.handle('mm.callAnswer', async () => ({ url: ringer.answer()?.url ?? '' }))
    orca.panels.handle('mm.callDecline', async () => {
      await ringer.declineIncoming()
      return { ok: true as const }
    })
    orca.panels.handle('mm.callCancel', async () => {
      ringer.cancelOutgoing()
      return { ok: true as const }
    })
    orca.panels.handle('mm.callDismiss', async () => {
      ringer.dismissOutgoing()
      return { ok: true as const }
    })

    orca.panels.handle('mm.callInfo', async ({ invites }) => {
      const info: Record<string, CallInfo> = {}
      if (!callsGateway) return { info }
      await Promise.all(
        invites.filter((i) => INVITE.test(i)).slice(0, 20).map(async (invite) => {
          const res = await fetch(`${callsGateway}/api/calls/status?invite=${encodeURIComponent(invite)}`, { redirect: 'error' }).catch(() => null)
          const data = res?.ok ? ((await res.json().catch(() => null)) as CallInfo | null) : null
          if (data) info[invite] = data
        })
      )
      return { info }
    })

    orca.panels.handle('mm.updatePost', async ({ postId, message }) =>
      withAuth(async (authToken) => {
        const post = await client.updatePost(serverUrl, authToken, postId, message)
        return { post }
      })
    )

    orca.panels.handle('mm.deletePost', async ({ postId }) =>
      withAuth(async (authToken) => {
        await client.deletePost(serverUrl, authToken, postId)
        return { ok: true as const }
      })
    )

    orca.panels.handle('mm.markRead', async ({ channelId }) =>
      withAuth(async (authToken) => {
        await client.markChannelRead(serverUrl, authToken, channelId)
        const ch = channelsById.get(channelId)
        if (ch) {
          ch.unreadCount = 0
          ch.mentionCount = 0
          broadcastState()
          orca.panels.post('mm.channelChanged', { channel: channelOut(ch) })
        }
        if (inbox.removeChannel(channelId)) publishInbox()
        return { ok: true as const }
      })
    )

    orca.panels.handle('mm.setViewing', async ({ channelId, rootId, visible, focused }) => {
      viewingChannelId = channelId
      viewingRootId = rootId ?? null
      panelVisible = visible
      panelFocused = focused ?? true
      return { ok: true as const }
    })

    orca.panels.handle('mm.users', async ({ query }) =>
      withAuth(async (authToken) => {
        const list = await client.listUsers(serverUrl, authToken, query)
        for (const u of list) usersById.set(u.id, u)
        return { users: list.filter((u) => u.id !== me?.id) }
      })
    )

    orca.panels.handle('mm.openDm', async ({ userId }) =>
      withAuth(async (authToken, currentMe) => {
        const raw = await client.openDirectChannel(serverUrl, authToken, currentMe.id, userId)
        await resolveMissingUsers([userId])
        const userRecord: Record<string, MmUser> = {}
        for (const [id, u] of usersById.entries()) userRecord[id] = u
        const channel = mapChannel(raw, undefined, currentMe.id, userRecord)
        channelsById.set(channel.id, channel)
        return { channel }
      })
    )

    const attachments = createAttachmentOpener({
      account: () => prefix,
      fetchFile: async (fileId) => {
        if (!token) throw Object.assign(new Error('Sign-in required'), { code: 'not_permitted' })
        const { buf } = await client.fetchBinary(serverUrl, token, `/api/v4/files/${encodeURIComponent(fileId)}`, FILE_MAX_BYTES)
        return buf
      },
      ...(deps.linearRun ? { runOrca: deps.linearRun } : {}),
    })
    orca.panels.handle('mm.openAttachment', async ({ fileId, name, target }) =>
      withAuth(async () => attachments.open(fileId, name, target === 'external' ? 'external' : 'orca'))
    )

    orca.panels.handle('mm.avatar', async ({ userId }) =>
      withAuth(async (authToken) => client.fetchUserImage(serverUrl, authToken, userId))
    )

    orca.panels.handle('mm.fileChunk', async ({ fileId, index, kind }) =>
      withAuth(async (authToken) => {
        const suffix = kind === 'preview' ? '/preview' : kind === 'thumbnail' ? '/thumbnail' : ''
        // The viewer and a simultaneous download can request different bytes for the same ID.
        const path = `/api/v4/files/${encodeURIComponent(fileId)}${suffix}`
        let entry = fileCache.get(path)
        if (!entry) {
          const { mimeType, buf } = await client.fetchBinary(
            serverUrl,
            authToken,
            path,
            kind === 'thumbnail' ? 2 * 1024 * 1024 : FILE_MAX_BYTES
          )
          if (token !== authToken) throw new Error('Session changed')
          const timer = setTimeout(() => fileCache.delete(path), FILE_CACHE_TTL_MS)
          entry = { buf, mimeType, timer }
          fileCache.set(path, entry)
        }
        const chunkCount = Math.max(1, Math.ceil(entry.buf.byteLength / FILE_CHUNK_BYTES))
        const start = index * FILE_CHUNK_BYTES
        const base64 = entry.buf.subarray(start, start + FILE_CHUNK_BYTES).toString('base64')
        const result = { base64, index, chunkCount, size: entry.buf.byteLength, mimeType: entry.mimeType }
        if (index >= chunkCount - 1) {
          clearTimeout(entry.timer)
          fileCache.delete(path)
        }
        return result
      })
    )

    orca.panels.handle('mm.uploadChunk', async (input) =>
      withAuth(async (authToken) => {
        try {
          return await uploadChunk(authToken, input)
        } catch (err) {
          orca.log(`upload ${input.name} chunk ${input.index}: ${err instanceof Error ? err.message : err}`)
          throw err
        }
      })
    )

    async function uploadChunk(
      authToken: string,
      input: {
        uploadId: string
        index: number
        base64: string
        done: boolean
        channelId: string
        name: string
        mimeType: string
      }
    ) {
      const entry = uploads.get(input.uploadId) ?? { parts: [], size: 0 }
      if (input.index !== entry.parts.length) {
        uploads.delete(input.uploadId)
        throw Object.assign(new Error('Upload chunks out of order'), { code: 'invalid_params' })
      }
      const chunk = Buffer.from(input.base64, 'base64')
      entry.parts.push(chunk)
      entry.size += chunk.byteLength
      if (entry.size > UPLOAD_MAX_BYTES) {
        uploads.delete(input.uploadId)
        throw Object.assign(new Error('The file is larger than 50 MB'), { code: 'too_large' })
      }
      uploads.set(input.uploadId, entry)
      if (!input.done) return { file: null }
      uploads.delete(input.uploadId)
      const file = await client.uploadFile(
        serverUrl,
        authToken,
        input.channelId,
        input.name,
        input.mimeType,
        Buffer.concat(entry.parts)
      )
      return { file }
    }

    async function markThreadSeen(authToken: string, rootId: string): Promise<void> {
      if (!me || !selectedTeamId) return
      await client.markThreadRead(serverUrl, authToken, me.id, selectedTeamId, rootId).catch(() => undefined)
    }

    /** A thread, or a channel's messages since a time, as a transcript for the model. */
    async function loadSource(authToken: string, currentMe: MmUser, src: { channelId: string; since?: number; rootId?: string }) {
      const { channelId, rootId } = src
      const since = src.since ?? 0
      const posts = rootId
        ? Object.values((await client.getThread(serverUrl, authToken, rootId)).posts).sort((a, b) => a.createAt - b.createAt)
        : await client.getPostsSince(serverUrl, authToken, channelId, since)
      const relevant = posts.filter((p) => rootId || p.createAt > since)
      await resolveMissingUsers(relevant.map((p) => p.userId))
      const nameOf = (id: string) => {
        const u = usersById.get(id)
        return id === currentMe.id ? `${u?.displayName ?? 'me'} (the user)` : u?.displayName || u?.username || 'someone'
      }
      const ch = channelsById.get(channelId)
      const where = rootId ? 'thread' : ch?.type === 'D' || ch?.type === 'G' ? 'direct messages' : `channel #${ch?.displayName ?? ''}`
      const prompt = `User: @${currentMe.username} (${currentMe.displayName}).\nSource: ${where}.\n\nMessages:\n${buildTranscript(relevant, nameOf)}`
      return { posts: relevant, prompt }
    }

    orca.panels.handle('mm.summarize', async ({ channelId, since, rootId }) =>
      withAuth(async (authToken, currentMe) => {
        const { posts, prompt } = await loadSource(authToken, currentMe, { channelId, since, rootId })
        if (!posts.length) return { text: '_No new messages._', count: 0 }
        const text = await runModel(prompt)
        return { text, count: posts.length }
      })
    )

    orca.panels.handle('mm.linearTeams', async ({ channelId }) => {
      const list = await linear.teams()
      const byChannel = ((await orca.storage.get(prefix + 'linearTeamByChannel')) ?? {}) as Record<string, string>
      const last = (await orca.storage.get(prefix + 'linearTeamLast')) as string | null
      const preferred = byChannel[channelId] ?? last ?? ''
      return { teams: list, defaultTeam: list.some((t) => t.key === preferred) ? preferred : list[0]?.key ?? '' }
    })

    // Issue state changes; keep answers for a few minutes only.
    const linearInfoCache = new Map<string, { at: number; info: LinearIssueInfo | null }>()
    orca.panels.handle('mm.linearInfo', async ({ ids }) => {
      const out: Record<string, LinearIssueInfo> = {}
      for (const id of ids.slice(0, 15)) {
        const cached = linearInfoCache.get(id)
        let info = cached && Date.now() - cached.at < 5 * 60_000 ? cached.info : undefined
        if (info === undefined) {
          info = await linear.issue(id).catch(() => null)
          linearInfoCache.set(id, { at: Date.now(), info })
        }
        if (info) out[id] = info
      }
      return { info: out }
    })

    orca.panels.handle('mm.linearMembers', async ({ team }) => ({ members: await linear.members(team) }))

    orca.panels.handle('mm.linearDraft', async ({ channelId, since, rootId }) =>
      withAuth(async (authToken, currentMe) => {
        const { posts, prompt } = await loadSource(authToken, currentMe, { channelId, since, rootId })
        if (!posts.length) return { issues: [], count: 0 }
        const today = new Date().toISOString().slice(0, 10)
        const answer = await runModel(`Today is ${today}.\n${prompt}`, DRAFT_SYSTEM_PROMPT)
        // Names in the transcript are display names; Linear knows usernames. Send both for matching.
        const byName = new Map<string, MmUser>()
        for (const p of posts) {
          const u = usersById.get(p.userId)
          if (u) byName.set(u.displayName.toLowerCase(), u)
        }
        const issues = parseDrafts(answer).map((d) => {
          const u = byName.get(d.assignee.toLowerCase())
          return { ...d, assigneeHints: [d.assignee, ...(u ? [u.username, u.firstName, u.nickname] : [])].filter(Boolean) }
        })
        return { issues, count: posts.length }
      })
    )

    orca.panels.handle('mm.githubCreate', async (input) =>
      withAuth(async () => createGithubIssue(input, deps.githubRun))
    )

    orca.panels.handle('mm.linearCreate', async ({ channelId, rootId, team, issues, postBack }) =>
      withAuth(async (authToken) => {
        const ch = channelsById.get(channelId)
        const teamName = teams.find((t) => t.id === selectedTeamId)?.name
        const link = rootId && teamName ? `${serverUrl}/${teamName}/pl/${rootId}` : ''
        const source = link ? `[${ch?.type === 'O' || ch?.type === 'P' ? `#${ch.displayName}` : 'Mattermost'} thread](${link})` : `#${ch?.displayName ?? 'Mattermost'}`
        const owner = prefix
        const sourceServer = serverUrl
        const created: CreatedIssue[] = []
        for (const issue of issues.slice(0, 8)) {
          const description = `${issue.description.trim()}\n\n---\nFrom Mattermost: ${source}`
          created.push(await linear.create(team, { ...issue, description }))
        }
        const byChannel = ((await orca.storage.get(owner + 'linearTeamByChannel')) ?? {}) as Record<string, string>
        await orca.storage.set(owner + 'linearTeamByChannel', { ...byChannel, [channelId]: team })
        await orca.storage.set(owner + 'linearTeamLast', team)
        if (token === authToken && owner === prefix && postBack && rootId && created.length) {
          const lines = created.map((c) => `- [${c.identifier}](${c.url}) ${c.title}${c.assignee ? ` → ${c.assignee}` : ''}`)
          await client
            .createPost(sourceServer, authToken, channelId, `📋 Created in Linear:\n${lines.join('\n')}`, rootId, undefined, { orca_generated: true })
            .catch((err) => orca.log(`linear post back: ${err instanceof Error ? err.message : err}`))
        }
        return { created }
      })
    )

    orca.panels.handle('mm.search', async ({ terms }) =>
      withAuth(async (authToken) => {
        if (!selectedTeamId || !terms.trim()) return { posts: [], users: {} }
        const found = await client.searchPosts(serverUrl, authToken, selectedTeamId, terms.trim())
        await resolveMissingUsers(found.map((p) => p.userId))
        const posts = found.slice(0, 20).map((p) => {
          const ch = channelsById.get(p.channelId)
          // Search results only need a snippet; full text stays on the server.
          return { ...p, message: p.message.slice(0, 2000), channelName: ch?.displayName ?? '', channelType: ch?.type ?? 'O' }
        })
        return { posts, users: usersFor(posts.map((p) => p.userId)) }
      })
    )

    orca.panels.handle('mm.inbox', async () => inboxView())

    orca.panels.handle('mm.threads', async () =>
      withAuth(async (authToken) => {
        const currentMe = me
        const teamId = selectedTeamId
        if (!currentMe || !teamId) return { threads: [], users: {}, unfollowed: [] }
        const list = await client.getFollowedThreads(serverUrl, authToken, currentMe.id, teamId)
        await resolveMissingUsers(list.flatMap((t) => [t.root.userId, ...t.participantIds]))
        const users: Record<string, MmUser> = {}
        const now = Date.now()
        for (const t of list) {
          if (t.unreadReplies > 0) serverUnreadThreads.add(t.root.id)
          else serverUnreadThreads.delete(t.root.id)
        }
        const threads = list.map((t) => {
          const ch = channelsById.get(t.root.channelId)
          const until = snoozes[`thread:${t.root.id}`] ?? 0
          for (const id of [t.root.userId, ...t.participantIds]) {
            const u = usersById.get(id)
            if (u) users[id] = u
          }
          return {
            ...t,
            channelId: t.root.channelId,
            channelName: ch?.displayName ?? '',
            channelType: (ch?.type ?? 'O') as 'O' | 'P' | 'D' | 'G',
            ...(until > now ? { snoozedUntil: until } : {}),
          }
        })
        const gone = Object.values(unfollowed).filter((t) => !threads.some((x) => x.root.id === t.root.id))
        for (const t of gone) {
          const u = usersById.get(t.root.userId)
          if (u) users[t.root.userId] = u
        }
        return { threads, unfollowed: gone, users }
      })
    )

    orca.panels.handle('mm.threadFollow', async ({ rootId, follow }) =>
      withAuth(async (authToken, currentMe) => {
        const teamId = selectedTeamId
        if (!teamId) throw new Error('No team selected')
        let snapshot: FollowedThread | null = null
        if (!follow) {
          // Keep what the Threads tab needs to show it under "Not following".
          const res = await client.getThread(serverUrl, authToken, rootId)
          const root = res.posts[rootId]
          if (root) {
            const ch = channelsById.get(root.channelId)
            snapshot = {
              root: { ...root, message: root.message.slice(0, 300), files: [], reactions: [], attachments: [], ownMessage: root.ownMessage.slice(0, 300) },
              channelId: root.channelId,
              channelName: ch?.displayName ?? '',
              channelType: (ch?.type ?? 'O') as 'O' | 'P' | 'D' | 'G',
              unreadReplies: 0,
              replyCount: Math.max(0, Object.keys(res.posts).length - 1),
              lastReplyAt: Math.max(...Object.values(res.posts).map((p) => p.createAt)),
              participantIds: [],
            }
          }
        }
        await client.setThreadFollowing(serverUrl, authToken, currentMe.id, teamId, rootId, follow)
        setUnfollowed(rootId, follow ? null : snapshot)
        if (!follow && inbox.remove(`thread:${rootId}`)) publishInbox()
        return { ok: true as const }
      })
    )

    orca.panels.handle('mm.threadsReadAll', async () =>
      withAuth(async (authToken, currentMe) => {
        const teamId = selectedTeamId
        if (!teamId) throw new Error('No team selected')
        await client.markAllThreadsRead(serverUrl, authToken, currentMe.id, teamId)
        serverUnreadThreads.clear()
        let changed = false
        for (const item of inbox.list()) {
          if (item.kind === 'thread' && inbox.remove(item.key)) changed = true
        }
        if (changed) publishInbox()
        return { ok: true as const }
      })
    )

    orca.panels.handle('mm.inboxSnooze', async ({ key, until }) => {
      snoozes = { ...snoozes, [key]: until }
      await orca.storage.set(prefix + 'snoozes', snoozes)
      publishInbox()
      return { ok: true as const }
    })

    orca.panels.handle('mm.inboxDone', async ({ key }) =>
      withAuth(async (authToken) => {
        const item = inbox.get(key)
        if (!item) return { ok: true as const }
        inbox.remove(key)
        if (key in snoozes) {
          const { [key]: _drop, ...rest } = snoozes
          snoozes = rest
          void orca.storage.set(prefix + 'snoozes', snoozes).catch(() => undefined)
        }
        if (item.kind === 'thread') {
          clearThreadCards(item.rootId)
          await markThreadSeen(authToken, item.rootId)
        }
        publishInbox()
        return { ok: true as const }
      })
    )

    orca.panels.handle('mm.testNotify', async () => {
      const body = 'Notifications work. Mattermost messages will look like this.'
      announce('Test', body, { channelId: '', rootId: '' }, true)
      return showNotification('Test', body)
    })

    orca.panels.handle('mm.notifyLog', async () => ({ entries: notifyLog }))

    // Once per status bar press: the panel opens the newest message.
    orca.panels.handle('mm.takeOpenTarget', async () => {
      const fresh = Date.now() - openRequestedAt < OPEN_TARGET_TTL_MS
      openRequestedAt = 0
      return { target: fresh ? pendingOpen : null }
    })

    orca.commands.register('open', async () => {
      await openFromStatusBar()
    })

    orca.commands.register('call', async () => {
      await openCallPicker()
    })

    // Once per "Start a call" command: the panel shows the call picker.
    orca.panels.handle('mm.takeCallPicker', async () => {
      const fresh = Date.now() - callPickerRequestedAt < OPEN_TARGET_TTL_MS
      callPickerRequestedAt = 0
      return { open: fresh }
    })

    orca.panels.handle('mm.clientLog', async ({ message }) => {
      orca.log(`panel: ${message.slice(0, 500)}`)
      return { ok: true as const }
    })

    orca.panels.handle('mm.statuses', async ({ userIds }) =>
      withAuth(async (authToken) => ({
        statuses: await client.getStatuses(serverUrl, authToken, userIds.slice(0, 200)),
      }))
    )

    orca.panels.handle('mm.react', async ({ postId, emojiName, add }) =>
      withAuth(async (authToken, currentMe) => {
        if (add) {
          await client.addReaction(serverUrl, authToken, currentMe.id, postId, emojiName)
        } else {
          await client.removeReaction(serverUrl, authToken, currentMe.id, postId, emojiName)
        }
        return { ok: true as const }
      })
    )

    orca.panels.handle('mm.typing', async ({ channelId, parentId }) => {
      if (ws && ws.readyState === 1) {
        ws.send(
          JSON.stringify({
            seq: wsSeq++,
            action: 'user_typing',
            data: { channel_id: channelId, parent_id: parentId ?? '' },
          })
        )
      }
      return { ok: true as const }
    })

    mentions = createBotMentions(orca, {
      cli: deps.botCli,
      history: rootId => withAuth(async authToken => (await client.getThread(serverUrl, authToken, rootId)).posts),
      context: (post, query) => withAuth(authToken => {
        const channel = channelsById.get(post.channelId)
        const team = channel?.teamId || selectedTeamId || ''
        return botContext(client, serverUrl, authToken, channel, team, teams.find(t => t.id === team)?.name || '',
          post, id => usersById.get(id)?.username || (id === me?.id ? 'owner' : id), query)
      }),
      signedIn: () => !!me && !!token && !stopped,
      reply: (channelId, rootId, text) => withAuth(authToken =>
        client.createPost(serverUrl, authToken, channelId, text, rootId, undefined, { orca_bot_reply: true })
      ),
    })
    bridge = createOrcaBridge({
      orca,
      client,
      getSession: () => (token && me ? { serverUrl, token, me } : null),
      getChannel: (id) => channelsById.get(id),
      getTeamName: () => teams.find((t) => t.id === selectedTeamId)?.name ?? null,
      onAgentsBusy: (busy) => {
        const was = focusActive()
        agentsBusy = busy
        onFocusChanged(was)
      },
      getUserName: async (id) => {
        await resolveMissingUsers([id])
        const u = usersById.get(id)
        return u?.displayName || u?.username || 'User'
      },
    })
    createDevLinks(orca).register()
    void bridge.register().catch((err) => orca.log(`orca bridge: ${err instanceof Error ? err.message : err}`))

    snoozeTimer = setInterval(checkSnoozes, 30_000)
    lastTickAt = Date.now()
    healthTimer = setInterval(healthTick, timing.tickMs)

    startup = bootstrapFromStoredSession()
  }

  function deactivate(): void {
    stopped = true
    if (callTimer) clearInterval(callTimer)
    callTimer = null
    if (snoozeTimer) clearInterval(snoozeTimer)
    if (channelsRefreshTimer) clearTimeout(channelsRefreshTimer)
    channelsRefreshTimer = null
    for (const t of threadSeenTimers.values()) clearTimeout(t)
    threadSeenTimers.clear()
    if (healthTimer) clearInterval(healthTimer)
    healthTimer = null
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = null
    persistReliability()
    closeSocket()
    for (const entry of fileCache.values()) clearTimeout(entry.timer)
    fileCache.clear()
    uploads.clear()
  }

  return { activate: register, deactivate }
}

const workerInstance = createMattermostWorker()

export default function activate(orca: OrcaWorkerApi): void {
  workerInstance.activate(orca)
}

export function deactivate(): void {
  workerInstance.deactivate()
}
