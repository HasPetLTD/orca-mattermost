import type { MattermostClient } from './mm-client'
import type { MmChannel, MmPost } from './protocol'

// All excerpts must be safe for the audience that will see the bot's reply.
// In particular, a team search is never an authorization check.
export async function botContext(client: MattermostClient, server: string, token: string,
  channel: MmChannel | undefined, teamId: string, teamName: string, post: MmPost,
  author: (id: string) => string, query?: string): Promise<string> {
  const root = post.rootId || post.id
  const link = (id: string) => teamName ? `${server}/${teamName}/pl/${id}` : id
  const eligible = (p: MmPost) => p.channelId === post.channelId && !p.deleted && (!p.type || p.type === 'slack_attachment') &&
    p.id !== post.id && p.createAt <= post.createAt && p.editAt <= post.createAt
  const excerpt = (p: MmPost, size: number) => ({
    source: link(p.id), author: author(p.userId), time: p.createAt,
    text: p.message.length > size ? p.message.slice(0, size) + '…' : p.message,
    links: p.attachments.map(a => a.titleLink).filter(Boolean).slice(0, 3).map(s => s.slice(0, 512)),
    files: p.files.slice(0, 5).map(f => f.name.slice(0, 120)),
  })
  // Bound the serialized prompt even when posts carry long links or filenames.
  function excerpts(posts: MmPost[], size: number, budget: number) {
    const selected = []
    for (const p of posts) {
      const item = excerpt(p, size)
      budget -= JSON.stringify(item).length
      if (budget < 0) break
      selected.push(item)
    }
    return selected
  }
  if (query !== undefined) {
    // Disallow search operators from the model. Use the channel filter where
    // supported, and independently scope every hit by immutable channel ID.
    const words = (query.match(/[\p{L}\p{N}_-]+/gu) || []).slice(0, 6).join(' ').slice(0, 120)
    if (!words || !teamId) return 'Search unavailable.'
    const scope = channel && ['O', 'P'].includes(channel.type) ? `in:${channel.name} ` : ''
    const hits = await client.searchPosts(server, token, teamId, scope + words)
    return JSON.stringify({ terms: words, matches: excerpts(hits.filter(eligible).slice(0, 5), 650, 5000) })
  }
  const context = { conversation: channel?.displayName, thread: link(root), files: post.files.slice(0, 5).map(f => f.name.slice(0, 120)) }
  if (!post.rootId) return JSON.stringify(context)
  const { posts } = await client.getThread(server, token, root)
  const first = posts[root]
  const replies = Object.values(posts).filter(p => p.rootId === root && eligible(p))
    .sort((a, b) => a.createAt - b.createAt).slice(-10)
  return JSON.stringify({ ...context, original: first && eligible(first) ? excerpt(first, 3500) : null,
    replies: excerpts(replies.reverse(), 700, 8500).reverse() })
}
