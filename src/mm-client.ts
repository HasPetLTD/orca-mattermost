import type {
  MmCategory,
  MmChannel,
  MmAttachment,
  MmFileInfo,
  MmPost,
  MmReaction,
  MmTeam,
  MmUser,
} from './protocol'

export class MmApiError extends Error {
  readonly status: number
  readonly errorId: string

  constructor(status: number, message: string, errorId = '') {
    super(message)
    this.status = status
    this.errorId = errorId
  }
}

type RawUser = {
  id: string
  username: string
  first_name?: string
  last_name?: string
  nickname?: string
  notify_props?: Record<string, string>
}

export type NotifyProps = {
  desktop: 'all' | 'mention' | 'none'
  desktopThreads: 'all' | 'mention' | 'none'
}

export function mapNotifyProps(raw?: Record<string, string>): NotifyProps {
  const level = (v: string | undefined, fallback: NotifyProps['desktop']): NotifyProps['desktop'] =>
    v === 'all' || v === 'mention' || v === 'none' ? v : fallback
  return {
    desktop: level(raw?.desktop, 'mention'),
    desktopThreads: level(raw?.desktop_threads, 'all'),
  }
}

type RawTeam = {
  id: string
  name: string
  display_name?: string
}

type RawChannel = {
  id: string
  team_id: string
  type: 'O' | 'P' | 'D' | 'G'
  name: string
  display_name?: string
  header?: string
  purpose?: string
  last_post_at?: number
  total_msg_count?: number
  total_msg_count_root?: number
  delete_at?: number
}

type RawChannelMember = {
  channel_id: string
  msg_count?: number
  msg_count_root?: number
  mention_count?: number
  mention_count_root?: number
  last_viewed_at?: number
  notify_props?: { desktop?: string; mark_unread?: string }
}

type RawCategory = {
  id: string
  type: 'favorites' | 'channels' | 'direct_messages' | 'custom'
  display_name?: string
  sorting?: string
  collapsed?: boolean
  channel_ids?: string[]
}

type RawFileInfo = {
  id: string
  name?: string
  extension?: string
  size?: number
  mime_type?: string
  has_preview_image?: boolean
  width?: number
  height?: number
}

type RawPost = {
  delete_at?: number
  id: string
  channel_id: string
  user_id: string
  root_id?: string
  message?: string
  create_at?: number
  update_at?: number
  edit_at?: number
  type?: string
  reply_count?: number
  metadata?: { files?: RawFileInfo[]; reactions?: RawReaction[] }
  props?: { attachments?: RawMessageAttachment[]; [key: string]: unknown }
}

type RawMessageAttachment = {
  color?: string
  footer?: string
  pretext?: string
  author_name?: string
  title?: string
  title_link?: string
  text?: string
  fallback?: string
  fields?: { title?: string; value?: unknown; short?: boolean }[]
}

function mapAttachment(a: RawMessageAttachment): MmAttachment {
  return {
    color: a.color ?? '',
    pretext: a.pretext ?? '',
    title: a.title ?? '',
    titleLink: a.title_link ?? '',
    text: a.text || (a.title || a.pretext ? '' : (a.fallback ?? '')),
    fields: (a.fields ?? [])
      .filter((f) => f.title || (f.value != null && f.value !== ''))
      .map((f) => ({ title: f.title ?? '', value: String(f.value ?? ''), short: Boolean(f.short) })),
    footer: a.footer ?? '',
  }
}

/** Bots (monitoring, CI) put the text in message attachments; turn them into Markdown. */
export function attachmentsText(list: RawMessageAttachment[] | undefined): string {
  return (Array.isArray(list) ? list : [])
    .map((a) => {
      const title = a.title ? (a.title_link ? `[${a.title}](${a.title_link})` : a.title) : ''
      const fields = (a.fields ?? [])
        .filter((f) => f.title || (f.value != null && f.value !== ''))
        .map((f) => `**${f.title ?? ''}:** ${String(f.value ?? '')}`)
      const parts = [a.pretext, a.author_name, title && `**${title}**`, a.text, ...fields].filter(Boolean)
      if (a.fallback && !parts.includes(a.fallback)) parts.push(a.fallback)
      if (a.footer) parts.push(a.footer)
      return parts.join('\n')
    })
    .filter(Boolean)
    .join('\n\n')
}

export type RawReaction = {
  user_id: string
  post_id?: string
  emoji_name: string
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) throw new Error('Server URL is required')
  const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Server URL must use https:// or http://')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Enter only the server URL, without credentials, query or fragment')
  }
  return parsed.toString().replace(/\/+$/, '')
}

export function mapUser(raw: RawUser): MmUser {
  const full = [raw.first_name ?? '', raw.last_name ?? ''].filter(Boolean).join(' ').trim()
  const displayName = raw.nickname?.trim() || full || raw.username
  return {
    id: raw.id,
    username: raw.username,
    firstName: raw.first_name ?? '',
    lastName: raw.last_name ?? '',
    nickname: raw.nickname ?? '',
    displayName,
  }
}

export function mapFileInfo(f: RawFileInfo): MmFileInfo {
  return {
    id: f.id,
    name: f.name ?? 'file',
    extension: f.extension ?? '',
    size: f.size ?? 0,
    mimeType: f.mime_type ?? 'application/octet-stream',
    hasPreviewImage: Boolean(f.has_preview_image),
    ...(f.width !== undefined ? { width: f.width } : {}),
    ...(f.height !== undefined ? { height: f.height } : {}),
  }
}

export function mapPost(raw: RawPost): MmPost {
  const files = (raw.metadata?.files ?? []).map(mapFileInfo)
  return {
    id: raw.id,
    ...(raw.delete_at ? { deleted: true } : {}),
    channelId: raw.channel_id,
    userId: raw.user_id,
    rootId: raw.root_id ?? '',
    message: [raw.message ?? '', attachmentsText(raw.props?.attachments)].filter(Boolean).join('\n\n'),
    createAt: raw.create_at ?? 0,
    updateAt: raw.update_at ?? 0,
    editAt: raw.edit_at ?? 0,
    type: raw.type ?? '',
    replyCount: raw.reply_count ?? 0,
    files,
    reactions: (raw.metadata?.reactions ?? []).map(mapReaction),
    attachments: (Array.isArray(raw.props?.attachments) ? raw.props.attachments : []).map(mapAttachment),
    ...(raw.props?.orca_bot_reply === true ? { orcaBotReply: true } : {}),
    ownMessage: raw.message ?? '',
  }
}

export function mapReaction(raw: RawReaction): MmReaction {
  return { userId: raw.user_id, emojiName: raw.emoji_name }
}

export function mapChannel(
  raw: RawChannel,
  member: RawChannelMember | undefined,
  meId: string,
  usersById: Record<string, MmUser>
): MmChannel {
  let displayName = raw.display_name || raw.name
  let dmUserId: string | undefined
  if (raw.type === 'D') {
    const parts = raw.name.split('__')
    const otherId = parts.find((p) => p !== meId) ?? parts[0]
    if (otherId) {
      dmUserId = otherId
      displayName = usersById[otherId]?.displayName || usersById[otherId]?.username || displayName
    }
  }
  // The panel shows root posts only (collapsed threads): thread replies belong to the Threads tab,
  // so a channel counts root posts, as Mattermost does with collapsed threads on.
  const rootCounts = typeof raw.total_msg_count_root === 'number'
  const totalMsgCount = (rootCounts ? raw.total_msg_count_root : raw.total_msg_count) ?? 0
  const msgCount = (rootCounts ? member?.msg_count_root : member?.msg_count) ?? totalMsgCount
  const unreadCount = Math.max(0, totalMsgCount - msgCount)
  return {
    id: raw.id,
    teamId: raw.team_id,
    type: raw.type,
    name: raw.name,
    // Channel and DM names are always shown in lowercase.
    displayName: displayName.toLowerCase(),
    header: raw.header ?? '',
    purpose: raw.purpose ?? '',
    lastPostAt: raw.last_post_at ?? 0,
    totalMsgCount,
    msgCount,
    mentionCount: (rootCounts ? member?.mention_count_root : member?.mention_count) ?? member?.mention_count ?? 0,
    unreadCount,
    lastViewedAt: member?.last_viewed_at ?? 0,
    muted: member?.notify_props?.mark_unread === 'mention',
    desktopNotify: member?.notify_props?.desktop ?? 'default',
    ...(dmUserId ? { dmUserId } : {}),
  }
}

export class MattermostClient {
  private readonly fetchImpl: typeof fetch

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl
  }

  private async requestJson<T>(
    serverUrl: string,
    path: string,
    options: { method?: string; token?: string; body?: unknown; timeoutMs?: number } = {}
  ): Promise<{ data: T; headers: Headers }> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    }
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    const res = await this.fetchImpl(`${serverUrl}${path}`, {
      method: options.method ?? 'GET',
      redirect: 'error',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
    })
    const text = await res.text()
    let parsed: unknown = null
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = text
      }
    }
    if (!res.ok) {
      const errObj = (parsed && typeof parsed === 'object' ? parsed : {}) as {
        id?: string
        message?: string
      }
      throw new MmApiError(
        res.status,
        errObj.message || `HTTP ${res.status}`,
        errObj.id || ''
      )
    }
    return { data: parsed as T, headers: res.headers }
  }

  async login(
    serverUrl: string,
    loginId: string,
    password: string,
    mfaToken?: string
  ): Promise<{ token: string; user: MmUser; notifyProps: NotifyProps }> {
    const payload: Record<string, string> = { login_id: loginId, password }
    if (mfaToken?.trim()) {
      payload.token = mfaToken.trim()
    }
    const { data, headers } = await this.requestJson<RawUser>(
      serverUrl,
      '/api/v4/users/login',
      { method: 'POST', body: payload }
    )
    const token = headers.get('Token') || headers.get('token')
    if (!token) {
      throw new MmApiError(500, 'Mattermost login response did not include Token header')
    }
    return { token, user: mapUser(data), notifyProps: mapNotifyProps(data.notify_props) }
  }

  async logout(serverUrl: string, token: string): Promise<void> {
    await this.requestJson(serverUrl, '/api/v4/users/logout', {
      method: 'POST',
      token,
    }).catch(() => undefined)
  }

  async getMe(serverUrl: string, token: string): Promise<{ user: MmUser; notifyProps: NotifyProps }> {
    const { data } = await this.requestJson<RawUser>(serverUrl, '/api/v4/users/me', { token })
    return { user: mapUser(data), notifyProps: mapNotifyProps(data.notify_props) }
  }

  async getTeams(serverUrl: string, token: string): Promise<MmTeam[]> {
    const { data } = await this.requestJson<RawTeam[]>(serverUrl, '/api/v4/users/me/teams', {
      token,
    })
    return data.map((t) => ({
      id: t.id,
      name: t.name,
      displayName: t.display_name || t.name,
    }))
  }

  async getChannelsForTeam(
    serverUrl: string,
    token: string,
    teamId: string
  ): Promise<{ channels: RawChannel[]; members: RawChannelMember[] }> {
    const [channelsRes, membersRes] = await Promise.all([
      this.requestJson<RawChannel[]>(
        serverUrl,
        `/api/v4/users/me/teams/${encodeURIComponent(teamId)}/channels?include_deleted=false`,
        { token }
      ),
      this.requestJson<RawChannelMember[]>(
        serverUrl,
        `/api/v4/users/me/teams/${encodeURIComponent(teamId)}/channels/members`,
        { token }
      ),
    ])
    return {
      channels: channelsRes.data.filter((c) => !c.delete_at),
      members: membersRes.data,
    }
  }

  async getCategories(serverUrl: string, token: string, teamId: string): Promise<MmCategory[]> {
    const { data } = await this.requestJson<{ categories?: RawCategory[]; order?: string[] }>(
      serverUrl,
      `/api/v4/users/me/teams/${encodeURIComponent(teamId)}/channels/categories`,
      { token }
    )
    const byId = new Map((data.categories ?? []).map((c) => [c.id, c]))
    const ordered = (data.order ?? []).map((id) => byId.get(id)).filter((c): c is RawCategory => !!c)
    for (const c of data.categories ?? []) if (!ordered.includes(c)) ordered.push(c)
    return ordered.map((c) => ({
      id: c.id,
      type: c.type,
      displayName: c.display_name || c.type,
      sorting: c.sorting ?? '',
      collapsed: Boolean(c.collapsed),
      channelIds: c.channel_ids ?? [],
    }))
  }

  async getPostAuthorId(serverUrl: string, token: string, postId: string): Promise<string> {
    const { data } = await this.requestJson<RawPost>(
      serverUrl,
      `/api/v4/posts/${encodeURIComponent(postId)}`,
      { token }
    )
    return data.user_id
  }

  /** User ids of a channel's members (first 50; enough for a group DM). */
  async getChannelMemberIds(serverUrl: string, token: string, channelId: string): Promise<string[]> {
    const { data } = await this.requestJson<{ user_id: string }[]>(
      serverUrl,
      `/api/v4/channels/${encodeURIComponent(channelId)}/members?per_page=50`,
      { token }
    )
    return data.map((m) => m.user_id)
  }

  async addReaction(
    serverUrl: string,
    token: string,
    userId: string,
    postId: string,
    emojiName: string
  ): Promise<void> {
    await this.requestJson(serverUrl, '/api/v4/reactions', {
      method: 'POST',
      token,
      body: { user_id: userId, post_id: postId, emoji_name: emojiName },
    })
  }

  async removeReaction(
    serverUrl: string,
    token: string,
    userId: string,
    postId: string,
    emojiName: string
  ): Promise<void> {
    await this.requestJson(
      serverUrl,
      `/api/v4/users/${encodeURIComponent(userId)}/posts/${encodeURIComponent(postId)}/reactions/${encodeURIComponent(emojiName)}`,
      { method: 'DELETE', token }
    )
  }

  async getUsersByIds(serverUrl: string, token: string, ids: string[]): Promise<MmUser[]> {
    const unique = Array.from(new Set(ids.filter(Boolean)))
    if (unique.length === 0) return []
    const { data } = await this.requestJson<RawUser[]>(serverUrl, '/api/v4/users/ids', {
      method: 'POST',
      token,
      body: unique,
    })
    return data.map(mapUser)
  }

  async listUsers(serverUrl: string, token: string, query?: string): Promise<MmUser[]> {
    if (query?.trim()) {
      const { data } = await this.requestJson<RawUser[]>(serverUrl, '/api/v4/users/search', {
        method: 'POST',
        token,
        body: { term: query.trim(), limit: 50 },
      })
      return data.map(mapUser)
    }
    const { data } = await this.requestJson<RawUser[]>(
      serverUrl,
      '/api/v4/users?per_page=100&active=true',
      { token }
    )
    return data.map(mapUser)
  }

  async openDirectChannel(
    serverUrl: string,
    token: string,
    myUserId: string,
    otherUserId: string
  ): Promise<RawChannel> {
    const { data } = await this.requestJson<RawChannel>(serverUrl, '/api/v4/channels/direct', {
      method: 'POST',
      token,
      body: [myUserId, otherUserId],
    })
    return data
  }

  async getChannelPosts(
    serverUrl: string,
    token: string,
    channelId: string,
    options: { before?: string; perPage?: number; collapsed?: boolean } = {}
  ): Promise<{ order: string[]; posts: Record<string, MmPost>; prevPostId: string }> {
    const perPage = Math.min(Math.max(options.perPage ?? 40, 1), 100)
    const params = new URLSearchParams({ per_page: String(perPage) })
    // Collapsed threads: root posts only, with reply_count filled (the server sends 0 otherwise).
    if (options.collapsed) params.set('collapsedThreads', 'true')
    if (options.before) params.set('before', options.before)
    const { data } = await this.requestJson<{
      order: string[]
      posts: Record<string, RawPost>
      prev_post_id?: string
    }>(serverUrl, `/api/v4/channels/${encodeURIComponent(channelId)}/posts?${params}`, { token })
    const posts: Record<string, MmPost> = {}
    for (const [id, raw] of Object.entries(data.posts ?? {})) {
      posts[id] = mapPost(raw)
    }
    return {
      order: data.order ?? [],
      posts,
      prevPostId: data.prev_post_id ?? '',
    }
  }

  async searchPosts(
    serverUrl: string,
    token: string,
    teamId: string,
    terms: string
  ): Promise<MmPost[]> {
    const { data } = await this.requestJson<{ order?: string[]; posts?: Record<string, RawPost> }>(
      serverUrl,
      `/api/v4/teams/${encodeURIComponent(teamId)}/posts/search`,
      {
        method: 'POST',
        token,
        body: { terms, is_or_search: false, page: 0, per_page: 20, include_deleted_channels: false },
      }
    )
    const posts = data.posts ?? {}
    return (data.order ?? []).map((id) => posts[id]).filter(Boolean).map(mapPost)
  }

  async getPostsSince(
    serverUrl: string,
    token: string,
    channelId: string,
    since: number
  ): Promise<MmPost[]> {
    const { data } = await this.requestJson<{ order: string[]; posts: Record<string, RawPost> }>(
      serverUrl,
      `/api/v4/channels/${encodeURIComponent(channelId)}/posts?since=${since}`,
      { token }
    )
    return Object.values(data.posts ?? {})
      .map(mapPost)
      .sort((a, b) => a.createAt - b.createAt)
  }

  /** Unread followed threads (collapsed reply threads); empty when the server has them off. */
  async getUnreadThreads(
    serverUrl: string,
    token: string,
    userId: string,
    teamId: string
  ): Promise<{ root: MmPost; unreadReplies: number; lastReplyAt: number }[]> {
    const { data } = await this.requestJson<{
      threads?: { id: string; unread_replies?: number; last_reply_at?: number; post?: RawPost }[]
    }>(
      serverUrl,
      `/api/v4/users/${encodeURIComponent(userId)}/teams/${encodeURIComponent(teamId)}/threads?unread=true&per_page=25`,
      { token }
    )
    return (data.threads ?? [])
      .filter((t) => t.post && (t.unread_replies ?? 0) > 0)
      .map((t) => ({
        root: mapPost(t.post as RawPost),
        unreadReplies: t.unread_replies ?? 0,
        lastReplyAt: t.last_reply_at ?? 0,
      }))
  }

  /** Threads I follow, newest reply first; empty when the server has collapsed threads off. */
  async getFollowedThreads(
    serverUrl: string,
    token: string,
    userId: string,
    teamId: string
  ): Promise<{ root: MmPost; unreadReplies: number; replyCount: number; lastReplyAt: number; participantIds: string[] }[]> {
    const { data } = await this.requestJson<{
      threads?: {
        unread_replies?: number
        reply_count?: number
        last_reply_at?: number
        participants?: { id?: string }[]
        post?: RawPost
      }[]
    }>(
      serverUrl,
      `/api/v4/users/${encodeURIComponent(userId)}/teams/${encodeURIComponent(teamId)}/threads?per_page=30`,
      { token }
    )
    return (data.threads ?? [])
      .filter((t) => t.post)
      .map((t) => ({
        root: mapPost(t.post as RawPost),
        unreadReplies: t.unread_replies ?? 0,
        replyCount: t.reply_count ?? 0,
        lastReplyAt: t.last_reply_at ?? 0,
        participantIds: (t.participants ?? []).map((p) => p.id ?? '').filter(Boolean),
      }))
  }

  /** Follows or stops following a thread on the server; this also stops its notifications on every device. */
  async setThreadFollowing(
    serverUrl: string,
    token: string,
    userId: string,
    teamId: string,
    threadId: string,
    follow: boolean
  ): Promise<void> {
    await this.requestJson(
      serverUrl,
      `/api/v4/users/${encodeURIComponent(userId)}/teams/${encodeURIComponent(teamId)}/threads/${encodeURIComponent(threadId)}/following`,
      { method: follow ? 'PUT' : 'DELETE', token }
    )
  }

  async markAllThreadsRead(serverUrl: string, token: string, userId: string, teamId: string): Promise<void> {
    await this.requestJson(
      serverUrl,
      `/api/v4/users/${encodeURIComponent(userId)}/teams/${encodeURIComponent(teamId)}/threads/read`,
      { method: 'PUT', token }
    )
  }

  async markThreadRead(
    serverUrl: string,
    token: string,
    userId: string,
    teamId: string,
    threadId: string
  ): Promise<void> {
    await this.requestJson(
      serverUrl,
      `/api/v4/users/${encodeURIComponent(userId)}/teams/${encodeURIComponent(teamId)}/threads/${encodeURIComponent(threadId)}/read/${Date.now()}`,
      { method: 'PUT', token }
    )
  }

  async getThread(
    serverUrl: string,
    token: string,
    rootId: string
  ): Promise<{ order: string[]; posts: Record<string, MmPost> }> {
    const { data } = await this.requestJson<{
      order: string[]
      posts: Record<string, RawPost>
    }>(serverUrl, `/api/v4/posts/${encodeURIComponent(rootId)}/thread?perPage=80`, { token })
    const posts: Record<string, MmPost> = {}
    for (const [id, raw] of Object.entries(data.posts ?? {})) {
      posts[id] = mapPost(raw)
    }
    return { order: data.order ?? [], posts }
  }

  async createPost(
    serverUrl: string,
    token: string,
    channelId: string,
    message: string,
    rootId?: string,
    fileIds?: string[],
    props?: Record<string, unknown>
  ): Promise<MmPost> {
    const body: Record<string, unknown> = { channel_id: channelId, message }
    if (rootId) body.root_id = rootId
    if (fileIds?.length) body.file_ids = fileIds
    if (props) body.props = props
    const { data } = await this.requestJson<RawPost>(serverUrl, '/api/v4/posts', {
      method: 'POST',
      token,
      body,
    })
    return mapPost(data)
  }

  async uploadFile(
    serverUrl: string,
    token: string,
    channelId: string,
    name: string,
    mimeType: string,
    buf: Buffer
  ): Promise<MmFileInfo> {
    const form = new FormData()
    form.append('channel_id', channelId)
    form.append('files', new Blob([new Uint8Array(buf)], { type: mimeType }), name)
    const res = await this.fetchImpl(`${serverUrl}/api/v4/files`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: AbortSignal.timeout(120000),
    })
    const data = (await res.json().catch(() => ({}))) as {
      file_infos?: RawFileInfo[]
      message?: string
      id?: string
    }
    if (!res.ok || !data.file_infos?.[0]) {
      throw new MmApiError(res.status, data.message || `Upload failed (${res.status})`, data.id || '')
    }
    return mapFileInfo(data.file_infos[0])
  }

  async getStatuses(serverUrl: string, token: string, userIds: string[]): Promise<Record<string, string>> {
    if (userIds.length === 0) return {}
    const { data } = await this.requestJson<{ user_id: string; status: string }[]>(
      serverUrl,
      '/api/v4/users/status/ids',
      { method: 'POST', token, body: userIds }
    )
    const out: Record<string, string> = {}
    for (const s of data) out[s.user_id] = s.status
    return out
  }

  async updatePost(
    serverUrl: string,
    token: string,
    postId: string,
    message: string
  ): Promise<MmPost> {
    const { data } = await this.requestJson<RawPost>(
      serverUrl,
      `/api/v4/posts/${encodeURIComponent(postId)}/patch`,
      { method: 'PUT', token, body: { message } }
    )
    return mapPost(data)
  }

  async deletePost(serverUrl: string, token: string, postId: string): Promise<void> {
    await this.requestJson(serverUrl, `/api/v4/posts/${encodeURIComponent(postId)}`, {
      method: 'DELETE',
      token,
    })
  }

  /** Mattermost "mute": mark_unread 'mention' hides plain messages from unread counts and notifications. */
  async setChannelMuted(serverUrl: string, token: string, channelId: string, userId: string, muted: boolean): Promise<void> {
    await this.requestJson(
      serverUrl,
      `/api/v4/channels/${encodeURIComponent(channelId)}/members/${encodeURIComponent(userId)}/notify_props`,
      { method: 'PUT', token, body: { channel_id: channelId, user_id: userId, mark_unread: muted ? 'mention' : 'all' } }
    )
  }

  async leaveChannel(serverUrl: string, token: string, channelId: string, userId: string): Promise<void> {
    await this.requestJson(
      serverUrl,
      `/api/v4/channels/${encodeURIComponent(channelId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE', token }
    )
  }

  /** Moves a channel into another sidebar category (favorites included). */
  async moveChannelToCategory(serverUrl: string, token: string, teamId: string, channelId: string, categoryId: string): Promise<void> {
    const path = `/api/v4/users/me/teams/${encodeURIComponent(teamId)}/channels/categories`
    const { data } = await this.requestJson<{ categories?: RawCategory[] }>(serverUrl, path, { token })
    const changed: RawCategory[] = []
    for (const cat of data.categories ?? []) {
      const ids = cat.channel_ids ?? []
      if (cat.id === categoryId) {
        if (!ids.includes(channelId)) changed.push({ ...cat, channel_ids: [channelId, ...ids] })
      } else if (ids.includes(channelId)) {
        changed.push({ ...cat, channel_ids: ids.filter((id) => id !== channelId) })
      }
    }
    if (changed.length) await this.requestJson(serverUrl, path, { method: 'PUT', token, body: changed })
  }

  /** Creates an empty custom sidebar category; returns its id. */
  async createCategory(serverUrl: string, token: string, teamId: string, userId: string, name: string): Promise<string> {
    const { data } = await this.requestJson<{ id: string }>(
      serverUrl,
      `/api/v4/users/me/teams/${encodeURIComponent(teamId)}/channels/categories`,
      { method: 'POST', token, body: { user_id: userId, team_id: teamId, type: 'custom', display_name: name, channel_ids: [] } }
    )
    return data.id
  }

  /** Names (user ids for DMs, channel ids for group DMs) whose conversation is closed in the sidebar. */
  async getHiddenDms(serverUrl: string, token: string): Promise<Set<string>> {
    const { data } = await this.requestJson<{ category: string; name: string; value: string }[]>(
      serverUrl, '/api/v4/users/me/preferences', { token }
    )
    return new Set(
      data
        .filter((p) => (p.category === 'direct_channel_show' || p.category === 'group_channel_show') && p.value === 'false')
        .map((p) => p.name)
    )
  }

  /** Closes or reopens a DM (name: other user id) or group DM (name: channel id) in the sidebar. */
  async setDmShown(serverUrl: string, token: string, userId: string, group: boolean, name: string, shown: boolean): Promise<void> {
    await this.requestJson(serverUrl, `/api/v4/users/${encodeURIComponent(userId)}/preferences`, {
      method: 'PUT',
      token,
      body: [{ user_id: userId, category: group ? 'group_channel_show' : 'direct_channel_show', name, value: String(shown) }],
    })
  }

  async markChannelRead(serverUrl: string, token: string, channelId: string): Promise<void> {
    await this.requestJson(serverUrl, '/api/v4/channels/members/me/view', {
      method: 'POST',
      token,
      body: { channel_id: channelId },
    })
  }

  async fetchBinary(
    serverUrl: string,
    token: string,
    path: string,
    maxBytes: number
  ): Promise<{ mimeType: string; buf: Buffer }> {
    const res = await this.fetchImpl(`${serverUrl}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(60000),
    })
    if (!res.ok) {
      throw new MmApiError(res.status, `Failed to load file (${res.status})`)
    }
    const mimeType = res.headers.get('content-type') || 'application/octet-stream'
    if (Number(res.headers.get('content-length')) > maxBytes) {
      await res.body?.cancel().catch(() => undefined)
      throw new MmApiError(413, `File is larger than ${Math.round(maxBytes / 1024 / 1024)} MiB limit`)
    }
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      throw new MmApiError(413, `File is larger than ${Math.round(maxBytes / 1024 / 1024)} MiB limit`)
    }
    return { mimeType, buf }
  }

  async fetchUserImage(
    serverUrl: string,
    token: string,
    userId: string
  ): Promise<{ mimeType: string; base64: string }> {
    const { mimeType, buf } = await this.fetchBinary(
      serverUrl,
      token,
      `/api/v4/users/${encodeURIComponent(userId)}/image`,
      700 * 1024
    )
    return { mimeType, base64: buf.toString('base64') }
  }
}
