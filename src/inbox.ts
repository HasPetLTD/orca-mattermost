import type { InboxItem, MmChannel, MmPost } from './protocol'

// Keep the list short: the inbox is for what needs me now, not an archive.
const INBOX_MAX_ITEMS = 60

/**
 * Everything addressed to me that I have not handled: DMs (one card per conversation),
 * @mentions (one card per post) and replies in threads I follow (one card per thread).
 */
export class Inbox {
  private items = new Map<string, InboxItem>()

  list(): InboxItem[] {
    return [...this.items.values()].sort((a, b) => b.at - a.at).slice(0, INBOX_MAX_ITEMS)
  }

  clear(): void {
    this.items.clear()
  }

  has(key: string): boolean {
    return this.items.has(key)
  }

  get(key: string): InboxItem | undefined {
    return this.items.get(key)
  }

  /** Adds a new message; returns false when nothing changed. */
  add(kind: InboxItem['kind'], post: MmPost, channel: MmChannel | undefined, count = 1): boolean {
    const key = inboxKey(kind, post)
    const prev = this.items.get(key)
    if (prev && post.createAt <= prev.at) return false
    this.items.set(key, {
      key,
      kind,
      channelId: post.channelId,
      channelName: channel?.displayName ?? '',
      channelType: channel?.type ?? 'O',
      rootId: post.rootId || (kind === 'thread' ? post.id : ''),
      // Clip long messages: the whole list travels to the panel in one event.
      post: { ...post, message: post.message.slice(0, 800) },
      count: (prev?.count ?? 0) + count,
      at: post.createAt,
    })
    return true
  }

  /** Removes one card. */
  remove(key: string): boolean {
    return this.items.delete(key)
  }

  /**
   * Removes the cards a channel read covers: its DM card and its mentions, not threads.
   * With `readAt`, a card for a message newer than the read stays.
   */
  removeChannel(channelId: string, readAt = Infinity): boolean {
    let changed = false
    for (const [key, item] of this.items) {
      if (item.channelId === channelId && (item.kind === 'dm' || item.kind === 'mention') && item.at <= readAt) {
        this.items.delete(key)
        changed = true
      }
    }
    return changed
  }
}

export function inboxKey(kind: InboxItem['kind'], post: MmPost): string {
  if (kind === 'dm') return `ch:${post.channelId}`
  if (kind === 'thread') return `thread:${post.rootId || post.id}`
  return `post:${post.id}`
}

/** True when the text mentions this user by name, or the whole channel. */
export function textMentions(text: string, username: string): boolean {
  if (/\B@(all|channel|here)\b/i.test(text)) return true
  const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\B@${escaped}\\b`, 'i').test(text)
}
