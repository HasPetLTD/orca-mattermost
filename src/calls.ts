// Ringing for calls, Slack style: a call in a DM or group DM rings the other members.
// The call post carries `props.orca_call` = { invite, url, ring: [userIds] }. The callee's
// plugin sees the post and rings; the caller's plugin follows the call on the calls gateway
// (who joined) and the post's reactions (❌ = declined). Nothing else is needed on the server.

export const CALL_PROP = 'orca_call'
export const RING_MS = 45_000
export const DECLINE_EMOJI = 'x'
/** How long the final state ("Alex joined", "No answer") stays on screen. */
const DONE_SHOW_MS = 5_000

export type CallProp = { invite: string; url: string; ring: string[] }

export type IncomingCall = {
  postId: string
  channelId: string
  invite: string
  url: string
  fromUserId: string
  fromName: string
  /** Group DM name, or '' for a 1:1 DM. */
  groupName: string
  startedAt: number
}

export type OutgoingState = 'ringing' | 'joined' | 'declined' | 'missed' | 'cancelled'

export type OutgoingCall = {
  postId: string
  channelId: string
  invite: string
  url: string
  ring: { userId: string; name: string }[]
  declined: string[]
  state: OutgoingState
  startedAt: number
  doneAt: number
}

export type CallState = { incoming: IncomingCall | null; outgoing: OutgoingCall | null }

export type RingerDeps = {
  /** Number of people in the call now, or null when the gateway does not answer. */
  participants: (invite: string) => Promise<number | null>
  editPost: (postId: string, message: string) => Promise<void>
  decline: (postId: string) => Promise<void>
  /** Incoming call: desktop notification and the panel. */
  ring: (call: IncomingCall) => void
  /** Any change: the panel and the status bar redraw. */
  changed: (state: CallState) => void
  now?: () => number
}

export function readCallProp(props: unknown): CallProp | null {
  const p = (props as Record<string, unknown> | null)?.[CALL_PROP] as Partial<CallProp> | undefined
  if (!p || typeof p.invite !== 'string' || typeof p.url !== 'string' || !Array.isArray(p.ring)) return null
  return { invite: p.invite, url: p.url, ring: p.ring.filter((id): id is string => typeof id === 'string') }
}

export function callMessage(url: string, state: 'started' | OutgoingState, names = ''): string {
  const link = `[join the call](${url})`
  switch (state) {
    case 'missed':
      return `:telephone_receiver: Missed call · ${link}`
    case 'cancelled':
      return ':telephone_receiver: Call cancelled'
    case 'declined':
      return `:telephone_receiver: Call declined${names ? ` by ${names}` : ''} · ${link}`
    default:
      return `:telephone_receiver: Call started: ${link}`
  }
}

export function createRinger(deps: RingerDeps) {
  const now = deps.now ?? Date.now
  let incoming: IncomingCall | null = null
  let outgoing: OutgoingCall | null = null

  const state = (): CallState => ({ incoming, outgoing })
  const changed = () => deps.changed(state())

  function finish(next: OutgoingState) {
    if (!outgoing || outgoing.state !== 'ringing') return
    outgoing.state = next
    outgoing.doneAt = now()
    if (next !== 'joined') {
      const names = outgoing.ring.filter((r) => outgoing!.declined.includes(r.userId)).map((r) => r.name).join(', ')
      void deps.editPost(outgoing.postId, callMessage(outgoing.url, next, names)).catch(() => undefined)
    }
    changed()
  }

  return {
    state,
    reset() {
      incoming = outgoing = null
      changed()
    },

    /** The caller posted a call that rings these people. */
    startOutgoing(call: Omit<OutgoingCall, 'declined' | 'state' | 'startedAt' | 'doneAt'>) {
      if (!call.ring.length) return
      outgoing = { ...call, declined: [], state: 'ringing', startedAt: now(), doneAt: 0 }
      changed()
    },

    cancelOutgoing() {
      finish('cancelled')
    },

    dismissOutgoing() {
      outgoing = null
      changed()
    },

    /** A new post: rings when it is a fresh call for me from someone else. */
    onPost(post: { id: string; channelId: string; userId: string; createAt: number; props: unknown }, meId: string, fromName: string, groupName: string) {
      const prop = readCallProp(post.props)
      if (!prop || post.userId === meId || !prop.ring.includes(meId)) return false
      if (now() - post.createAt > RING_MS) return false
      incoming = {
        postId: post.id,
        channelId: post.channelId,
        invite: prop.invite,
        url: prop.url,
        fromUserId: post.userId,
        fromName,
        groupName,
        startedAt: post.createAt,
      }
      deps.ring(incoming)
      changed()
      return true
    },

    /** The call post changed: the caller cancelled it, or it timed out on their side. */
    onPostEdited(postId: string) {
      if (incoming?.postId === postId) {
        incoming = null
        changed()
      }
    },

    onReaction(postId: string, userId: string, emoji: string) {
      if (!outgoing || outgoing.postId !== postId || emoji !== DECLINE_EMOJI) return
      if (!outgoing.ring.some((r) => r.userId === userId) || outgoing.declined.includes(userId)) return
      outgoing.declined.push(userId)
      if (outgoing.declined.length >= outgoing.ring.length) finish('declined')
      else changed()
    },

    answer(): IncomingCall | null {
      const call = incoming
      incoming = null
      changed()
      return call
    },

    async declineIncoming() {
      const call = incoming
      if (!call) return
      incoming = null
      changed()
      await deps.decline(call.postId)
    },

    /** Called every few seconds while a call rings or shows its final state. */
    async tick() {
      const t = now()
      if (incoming) {
        if (t - incoming.startedAt > RING_MS) {
          incoming = null
          changed()
        } else {
          // Answered on another device (phone, browser): the caller is no longer alone.
          const count = await deps.participants(incoming.invite)
          if (incoming && count !== null && count >= 2) {
            incoming = null
            changed()
          }
        }
      }
      if (outgoing) {
        if (outgoing.state !== 'ringing') {
          if (t - outgoing.doneAt > DONE_SHOW_MS) {
            outgoing = null
            changed()
          }
          return
        }
        const count = await deps.participants(outgoing.invite)
        if (outgoing?.state !== 'ringing') return
        if (count !== null && count >= 2) finish('joined')
        else if (t - outgoing.startedAt > RING_MS) finish('missed')
      }
    },
  }
}

export type Ringer = ReturnType<typeof createRinger>
