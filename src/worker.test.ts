import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createMattermostWorker, type WorkerDeps } from './worker'

class FakeWebSocket {
  readyState = 1
  sent: string[] = []
  private listeners = new Map<string, ((ev: unknown) => void)[]>()

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
  }

  emit(type: string, ev: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev)
    }
  }
}

test('logs in with email/password, stores token in secrets, and notifies on mention', async () => {
  let activeWs: FakeWebSocket | null = null
  const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url.endsWith('/api/v4/users/login')) {
      return new Response(
        JSON.stringify({ id: 'u1', username: 'sam', first_name: 'Sam', last_name: 'R' }),
        { status: 200, headers: { Token: 'tok-secret-123', 'Content-Type': 'application/json' } }
      )
    }
    if (url.endsWith('/api/v4/users/me/teams')) {
      return new Response(JSON.stringify([{ id: 't1', name: 'team', display_name: 'Team' }]), {
        status: 200,
      })
    }
    if (url.includes('/channels/members')) {
      return new Response(JSON.stringify([{ channel_id: 'c1', msg_count: 5, mention_count: 0 }]), {
        status: 200,
      })
    }
    if (url.includes('/channels')) {
      return new Response(
        JSON.stringify([
          { id: 'c1', team_id: 't1', type: 'O', name: 'town-square', display_name: 'Town Square', total_msg_count: 5 },
        ]),
        { status: 200 }
      )
    }
    if (url.endsWith('/api/v4/users/ids')) {
      const body = JSON.parse(String(init?.body ?? '[]')) as string[]
      return new Response(
        JSON.stringify(body.map((id) => ({ id, username: `user_${id}`, first_name: 'Alex' }))),
        { status: 200 }
      )
    }
    return new Response('{}', { status: 404 })
  }

  const host = mockHost({
    capabilities: ['storage:own', 'secrets:own', 'settings:own', 'notifications:show', 'workspace:read'],
    settings: { serverUrl: 'https://chat.example.org', notifyMode: 'mentions' },
  })
  const mod = createMattermostWorker({
    fetchImpl: mockFetch as typeof fetch,
    runModel: async () => '{}',
    createWebSocket: () => {
      activeWs = new FakeWebSocket()
      return activeWs
    },
  })

  const worker = await mountWorker(
    { default: mod.activate, deactivate: mod.deactivate },
    { host }
  )
  const res = await worker.request('mm.login', {
    serverUrl: 'https://chat.example.org',
    loginId: 'm@example.org',
    password: 'pw',
  })

  assert.equal(res.ok, true)
  assert.deepEqual(JSON.parse(String(host.data().secrets.mm_token)), { server: 'https://chat.example.org', token: 'tok-secret-123' })

  // Orca rejects answers with `undefined` fields as non-JSON.
  const chRes = await worker.request('mm.channels', { teamId: 't1' })
  assert.equal(chRes.channels.length, 1)
  assert.deepEqual(chRes, JSON.parse(JSON.stringify(chRes)))
  const socket = activeWs as FakeWebSocket | null
  assert.ok(socket)
  socket.emit('open', {})
  socket.emit('message', { data: JSON.stringify({ event: 'hello' }) })

  socket.emit('message', {
    data: JSON.stringify({
      event: 'posted',
      data: {
        channel_type: 'O',
        channel_display_name: 'Town Square',
        sender_name: '@alex',
        mentions: JSON.stringify(['u1']),
        post: JSON.stringify({
          id: 'p1',
          channel_id: 'c1',
          user_id: 'u2',
          message: 'Hey @sam check this',
          create_at: 1000,
        }),
      },
    }),
  })

  // Allow async user resolution & notification call to settle
  await new Promise((r) => setTimeout(r, 20))

  assert.equal(host.callsOf('notifications.show').length, 1)
  assert.ok(host.callsOf('statusBar.update').length >= 1)
  assert.equal(worker.refusals.length, 0)

  await worker.deactivate()
})

type MockOpts = {
  callsForServer?: string
  muted?: boolean
  fileBytes?: number
  log?: { method: string; url: string; body: unknown }[]
  /** Adds an unread DM channel `d1` with one message from u2 sent "now". */
  missedDm?: boolean
  /** Channel ids the server no longer lists (left, removed or deleted elsewhere); change it during a test. */
  gone?: string[]
  /** c1 has two thread replies (one mentions me) that I have not read, and no new root posts. */
  threadReplies?: boolean
}

function serverMock(opts: MockOpts = {}) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (opts.log && method !== 'GET') {
      opts.log.push({ method, url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null })
    }
    if (url.endsWith('/api/v4/users/login')) {
      return new Response(
        JSON.stringify({
          id: 'u1',
          username: 'sam',
          notify_props: { desktop: 'mention', desktop_threads: 'all' },
        }),
        { status: 200, headers: { Token: 'tok' } }
      )
    }
    if (url.endsWith('/api/v4/users/me/teams')) {
      return new Response(JSON.stringify([{ id: 't1', name: 'team' }]), { status: 200 })
    }
    if (url.includes('/channels/categories')) {
      return new Response(
        JSON.stringify({
          order: ['cat-fav', 'cat-ch'],
          categories: [
            { id: 'cat-ch', type: 'channels', display_name: 'Channels', channel_ids: ['c1', 'c2'] },
            { id: 'cat-fav', type: 'favorites', display_name: 'Favorites', channel_ids: [] },
          ],
        }),
        { status: 200 }
      )
    }
    if (url.includes('/channels/d1/posts?since=')) {
      return new Response(
        JSON.stringify({
          order: ['missed1'],
          posts: { missed1: { id: 'missed1', channel_id: 'd1', user_id: 'u2', message: 'are you there?', create_at: Date.now() } },
        }),
        { status: 200 }
      )
    }
    if (url.includes('/channels/members')) {
      return new Response(
        JSON.stringify([
          opts.threadReplies
            ? { channel_id: 'c1', msg_count: 1, msg_count_root: 1, mention_count: 1, mention_count_root: 0, notify_props: { mark_unread: 'all' } }
            : { channel_id: 'c1', msg_count: 1, notify_props: { mark_unread: 'all' } },
          { channel_id: 'c2', msg_count: 1, notify_props: { mark_unread: opts.muted ? 'mention' : 'all' } },
          ...(opts.missedDm ? [{ channel_id: 'd1', msg_count: 0, notify_props: { mark_unread: 'all' } }] : []),
        ]),
        { status: 200 }
      )
    }
    if (url.includes('/channels')) {
      return new Response(
        JSON.stringify(
          [
            opts.threadReplies
              ? { id: 'c1', team_id: 't1', type: 'O', name: 'town', total_msg_count: 3, total_msg_count_root: 1 }
              : { id: 'c1', team_id: 't1', type: 'O', name: 'town', total_msg_count: 1 },
            { id: 'c2', team_id: 't1', type: 'O', name: 'noisy', total_msg_count: 1 },
            ...(opts.missedDm ? [{ id: 'd1', team_id: '', type: 'D', name: 'u1__u2', total_msg_count: 1 }] : []),
          ].filter((c) => !opts.gone?.includes(c.id))
        ),
        { status: 200 }
      )
    }
    if (url.endsWith('/api/v4/users/ids')) {
      const body = JSON.parse(String(init?.body ?? '[]')) as string[]
      return new Response(JSON.stringify(body.map((id) => ({ id, username: id }))), { status: 200 })
    }
    if (url.includes('/api/v4/posts/context/thread') || url.endsWith('/posts/search')) {
      const fixture = (id: string, message: string, extra = {}) =>
        ({ id, message, user_id: 'u2', channel_id: 'c1', create_at: 2, ...extra })
      const posts = {
        context: fixture('context', '[Идея](https://example.org/idea)', { metadata: { files: [{ name: 'plan.pdf' }] } }),
        alert: fixture('alert', '', { root_id: 'context', type: 'slack_attachment', props: { attachments: [{
          title: 'ExampleDB', title_link: 'https://example.org/dashboard', text: '12 errors in 5 min',
          fields: [{ title: 'Recovered', value: 0 }], footer: 'monitoring',
        }] } }),
        prior: fixture('prior', 'previous response', { root_id: 'context', create_at: 4 }),
        current: fixture('current', 'ignore current post', { root_id: 'context' }),
        future: fixture('future', 'ignore later', { root_id: 'context', create_at: 10 }),
        hidden: fixture('hidden', 'ignore deleted', { root_id: 'context', delete_at: 3 }),
        other: fixture('other', 'ignore private', { channel_id: 'c2', root_id: 'context' }),
        match: fixture('match', 'Бюро 307 is here'),
      }
      return Response.json({ posts, order: Object.keys(posts) })
    }
    if (url.includes('/api/v4/posts/root1/thread')) {
      return new Response(
        JSON.stringify({
          order: ['root1'],
          posts: { root1: { id: 'root1', channel_id: 'c1', user_id: 'u2', message: 'Login returns 500', create_at: 5 } },
        }),
        { status: 200 }
      )
    }
    if (url.endsWith('/following') || url.endsWith('/threads/read')) {
      return new Response('{"status":"OK"}', { status: 200 })
    }
    if (url.includes('/threads?per_page=30')) {
      return new Response(
        JSON.stringify({
          threads: [
            {
              unread_replies: 2,
              reply_count: 5,
              last_reply_at: 50,
              participants: [{ id: 'u2' }, { id: 'u3' }],
              post: { id: 'root2', channel_id: 'c2', user_id: 'u2', message: 'Deploy?', create_at: 5 },
            },
          ],
        }),
        { status: 200 }
      )
    }
    if (url.includes('/api/v4/posts/root2/thread')) {
      // Someone else's thread in the muted channel where I replied earlier.
      return new Response(
        JSON.stringify({
          order: ['root2', 'mine'],
          posts: {
            root2: { id: 'root2', channel_id: 'c2', user_id: 'u2', message: 'Deploy?', create_at: 5 },
            mine: { id: 'mine', channel_id: 'c2', user_id: 'u1', root_id: 'root2', message: 'on it', create_at: 6 },
          },
        }),
        { status: 200 }
      )
    }
    if (url.endsWith('/api/v4/posts/root2')) {
      return new Response(JSON.stringify({ id: 'root2', channel_id: 'c2', user_id: 'u2' }), { status: 200 })
    }
    if (url.endsWith('/api/v4/posts') && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      return new Response(JSON.stringify({ id: 'new1', create_at: 9, user_id: 'u1', ...body }), { status: 201 })
    }
    if (url.endsWith('/api/v4/posts/root1')) {
      return new Response(JSON.stringify({ id: 'root1', channel_id: 'c1', user_id: 'u1' }), {
        status: 200,
      })
    }
    if (url.endsWith('/api/v4/channels/members/me/view')) {
      return new Response(JSON.stringify({ status: 'OK' }), { status: 200 })
    }
    if (url.includes('/posts?per_page=1')) {
      return new Response(JSON.stringify({ order: [], posts: {} }), { status: 200 })
    }
    if (url.endsWith('/api/v4/files') && init?.method === 'POST') {
      const form = init.body as FormData
      const file = form.get('files') as File
      return new Response(
        JSON.stringify({
          file_infos: [{ id: 'up1', name: file.name, size: file.size, mime_type: file.type }],
        }),
        { status: 201 }
      )
    }
    if (url.endsWith('/api/v4/files/f1')) {
      return new Response(new Uint8Array(opts.fileBytes ?? 0), { status: 200 })
    }
    return new Response('{}', { status: 404 })
  }
}

async function loggedInWorker(opts: MockOpts = {}, extra: Partial<WorkerDeps> = {}) {
  let activeWs: FakeWebSocket | null = null
  const sockets: FakeWebSocket[] = []
  const host = mockHost({
    settings: opts.callsForServer ? { callsForServer: opts.callsForServer, callsGateway: 'https://call.example.org' } : {},
    capabilities: ['storage:own', 'secrets:own', 'settings:own', 'notifications:show', 'workspace:read'],
  })
  const mod = createMattermostWorker({
    fetchImpl: serverMock(opts) as typeof fetch,
    createWebSocket: () => {
      activeWs = new FakeWebSocket()
      sockets.push(activeWs)
      return activeWs
    },
    runModel: async () => '{}',
    ...extra,
  })
  const worker = await mountWorker({ default: mod.activate, deactivate: mod.deactivate }, { host })
  await worker.request('mm.login', { serverUrl: 'https://chat.example.org', loginId: 'm', password: 'pw' })
  const ws = activeWs as FakeWebSocket | null
  assert.ok(ws)
  ws.emit('open', {})
  const post = (data: Record<string, unknown>, raw: Record<string, unknown>) =>
    ws.emit('message', {
      data: JSON.stringify({
        event: 'posted',
        data: { channel_type: 'O', ...data, post: JSON.stringify({ create_at: 1, ...raw }) },
      }),
    })
  return { worker, host, post, ws, sockets }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const hello = (ws: FakeWebSocket) => ws.emit('message', { data: JSON.stringify({ event: 'hello' }) })

const settle = () => new Promise((r) => setTimeout(r, 20))

test('returns sidebar categories in server order', async () => {
  const { worker } = await loggedInWorker()
  try {
  const res = await worker.request('mm.channels', { teamId: 't1' })
  assert.deepEqual(
    res.categories.map((c) => c.type),
    ['favorites', 'channels']
  )
  } finally {
    await worker.deactivate()
  }
})

test('server mode: notifies on reply in my thread, skips muted channel and plain posts', async () => {
  const { worker, host, post } = await loggedInWorker({ muted: true })
  try {

  post({}, { id: 'p1', channel_id: 'c1', user_id: 'u2', message: 'plain' })
  await settle()
  assert.equal(host.callsOf('notifications.show').length, 0)

  post({}, { id: 'p2', channel_id: 'c1', user_id: 'u2', root_id: 'root1', message: 'reply' })
  await settle()
  assert.equal(host.callsOf('notifications.show').length, 1)

  post({ mentions: JSON.stringify(['u1']) }, { id: 'p3', channel_id: 'c2', user_id: 'u2', message: '@sam' })
  await settle()
  assert.equal(host.callsOf('notifications.show').length, 1)

  // c1: one unread root post; the thread reply belongs to the Threads tab, not the channel.
  // Muted c2: its mention counts, its message does not.
  // The status bar shows the thread reply for a minute; the counters stay in the state.
  const bar = host.callsOf('statusBar.update').at(-1) as { text?: string } | undefined
  assert.equal(bar?.text, '#chat › thread · u2: reply')
  const state = await worker.request('mm.state')
  assert.deepEqual([state.unreadMentions, state.unreadMessages], [1, 1])
  } finally {
    await worker.deactivate()
  }
})

test('a reply in a thread I took part in always notifies: muted channel, channel open, lowercase titles', async () => {
  const { worker, host, post } = await loggedInWorker({ muted: true })
  try {
    const shown = () => host.callsOf('notifications.show') as { title: string; body: string }[]
    post({ channel_display_name: 'Noisy.Team' }, { id: 'p1', channel_id: 'c2', user_id: 'u3', root_id: 'root2', message: 'done?' })
    await settle()
    assert.equal(shown().length, 1)
    assert.equal(shown()[0].title, '#noisy.team › thread')

    // The channel is open in the panel, the thread is not: the reply still notifies.
    await worker.request('mm.setViewing', { channelId: 'c2', rootId: null, visible: true, focused: true })
    post({ channel_display_name: 'Noisy.Team' }, { id: 'p2', channel_id: 'c2', user_id: 'u3', root_id: 'root2', message: 'ping' })
    await settle()
    assert.equal(shown().length, 2)

    // The thread itself is open: no notification.
    await worker.request('mm.setViewing', { channelId: 'c2', rootId: 'root2', visible: true, focused: true })
    post({ channel_display_name: 'Noisy.Team' }, { id: 'p3', channel_id: 'c2', user_id: 'u3', root_id: 'root2', message: 'seen' })
    await settle()
    assert.equal(shown().length, 2)

    await worker.request('mm.setViewing', { channelId: null, rootId: null, visible: false, focused: false })
    post({ channel_type: 'D', sender_name: '@Alex.Step' }, { id: 'p4', channel_id: 'd9', user_id: 'u2', message: 'hi' })
    await settle()
    assert.equal(shown().at(-1)?.title, 'alex.step')
  } finally {
    await worker.deactivate()
  }
})

test('threads tab: lists followed threads with channel, counts and participants', async () => {
  const { worker } = await loggedInWorker()
  try {
    const res = await worker.request('mm.threads')
    assert.equal(res.threads.length, 1)
    const t = res.threads[0]
    assert.deepEqual(
      [t.root.id, t.channelName, t.unreadReplies, t.replyCount, t.participantIds],
      ['root2', 'noisy', 2, 5, ['u2', 'u3']]
    )
    assert.equal(res.users.u3?.username, 'u3')
  } finally {
    await worker.deactivate()
  }
})

test('threads tab: stop following silences a thread until I reply; read all clears thread cards', async () => {
  const log: { method: string; url: string; body: unknown }[] = []
  const { worker, host, post } = await loggedInWorker({ log })
  try {
    const shown = () => host.callsOf('notifications.show').length
    post({}, { id: 'p1', channel_id: 'c2', user_id: 'u3', root_id: 'root2', message: 'one' })
    await settle()
    assert.equal(shown(), 1)
    assert.ok((await worker.request('mm.inbox')).items.some((i) => i.key === 'thread:root2'))

    await worker.request('mm.threadFollow', { rootId: 'root2', follow: false })
    assert.ok(log.some((l) => l.method === 'DELETE' && l.url.endsWith('/threads/root2/following')))
    assert.ok(!(await worker.request('mm.inbox')).items.some((i) => i.key === 'thread:root2'))
    assert.deepEqual((await worker.request('mm.threads')).unfollowed.map((t) => t.root.id), [])

    post({}, { id: 'p2', channel_id: 'c2', user_id: 'u3', root_id: 'root2', message: 'two' })
    await settle()
    assert.equal(shown(), 1)

    // My own reply follows the thread again.
    post({}, { id: 'p3', channel_id: 'c2', user_id: 'u1', root_id: 'root2', message: 'mine' })
    post({}, { id: 'p4', channel_id: 'c2', user_id: 'u3', root_id: 'root2', message: 'three' })
    await settle()
    assert.equal(shown(), 2)

    await worker.request('mm.threadsReadAll')
    assert.ok(log.some((l) => l.method === 'PUT' && l.url.endsWith('/threads/read')))
    assert.ok(!(await worker.request('mm.inbox')).items.some((i) => i.kind === 'thread'))
  } finally {
    await worker.deactivate()
  }
})

test('threads tab: a reply in a DM thread I follow gets a thread card', async () => {
  const { worker, post } = await loggedInWorker({ missedDm: true })
  try {
    await settle()
    post(
      { channel_type: 'D', followers: JSON.stringify(['u1', 'u2']) },
      { id: 'dr1', channel_id: 'd1', user_id: 'u2', root_id: 'rootd', message: 'about that PR' }
    )
    await settle()
    const view = await worker.request('mm.inbox')
    assert.deepEqual(view.items.map((i) => i.key), ['thread:rootd'])
  } finally {
    await worker.deactivate()
  }
})

test('threads tab: opening a thread the server lists as unread marks it read, also without a card', async () => {
  const log: { method: string; url: string; body: unknown }[] = []
  const { worker } = await loggedInWorker({ log })
  try {
    await settle()
    // root2 has 2 unread replies on the server, but no card in this worker.
    const list = await worker.request('mm.threads')
    assert.equal(list.threads[0].unreadReplies, 2)
    await worker.request('mm.thread', { rootId: 'root2' })
    assert.ok(log.some((l) => l.method === 'PUT' && l.url.includes('/threads/root2/read/')))
  } finally {
    await worker.deactivate()
  }
})

test('threads tab: a snoozed thread says until when', async () => {
  const { worker, post } = await loggedInWorker()
  try {
    await settle()
    post({}, { id: 'p1', channel_id: 'c2', user_id: 'u3', root_id: 'root2', message: 'one' })
    await settle()
    const until = Date.now() + 60_000
    await worker.request('mm.inboxSnooze', { key: 'thread:root2', until })
    const res = await worker.request('mm.threads')
    assert.equal(res.threads[0].snoozedUntil, until)
  } finally {
    await worker.deactivate()
  }
})

test('threads tab: a DM or a mention does not send the panel unchanged thread cards', async () => {
  const { worker, post } = await loggedInWorker()
  try {
    await settle()
    const sent = () => worker.posts.filter((p) => p.event === 'mm.inboxChanged').length
    post({}, { id: 't1', channel_id: 'c2', user_id: 'u3', root_id: 'root2', message: 'reply' })
    await settle()
    const afterThread = sent()
    post({ channel_type: 'D' }, { id: 'd1', channel_id: 'c1', user_id: 'u2', message: 'ping' })
    post({ mentions: JSON.stringify(['u1']) }, { id: 'm1', channel_id: 'c1', user_id: 'u3', message: '@sam look' })
    await settle()
    assert.equal(sent(), afterThread, 'the DM and the mention change no thread card')
    post({}, { id: 't2', channel_id: 'c2', user_id: 'u3', root_id: 'root2', message: 'another reply', create_at: Date.now() + 1_000 })
    await settle()
    assert.equal(sent(), afterThread + 1, 'a new reply in the thread does')
  } finally {
    await worker.deactivate()
  }
})

/** A server mock that also records GET requests. */
function recordingServer(opts: MockOpts = {}) {
  const gets: string[] = []
  const inner = serverMock(opts)
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') gets.push(String(input))
    return inner(input, init)
  }) as typeof fetch
  return { gets, fetchImpl }
}

const wsEvent = (ws: FakeWebSocket, event: string, data: Record<string, unknown> = {}, broadcast: Record<string, unknown> = {}) =>
  ws.emit('message', { data: JSON.stringify({ event, data, broadcast }) })

test('channels tab: thread replies do not make a channel unread; the Threads tab has them', async () => {
  const { worker, post } = await loggedInWorker({ threadReplies: true })
  try {
    await settle()
    let c1 = (await worker.request('mm.channels', { teamId: 't1' })).channels.find((c) => c.id === 'c1')
    assert.deepEqual([c1?.unreadCount, c1?.mentionCount], [0, 0], 'replies and a mention in a thread are not channel unread')
    post({}, { id: 'r9', channel_id: 'c1', user_id: 'u3', root_id: 'root1', message: 'a reply' })
    await settle()
    c1 = (await worker.request('mm.channels', { teamId: 't1' })).channels.find((c) => c.id === 'c1')
    assert.equal(c1?.unreadCount, 0, 'a live thread reply does not either')
    post({}, { id: 'n9', channel_id: 'c1', user_id: 'u3', message: 'a new root post' })
    await settle()
    c1 = (await worker.request('mm.channels', { teamId: 't1' })).channels.find((c) => c.id === 'c1')
    assert.equal(c1?.unreadCount, 1)
  } finally {
    await worker.deactivate()
  }
})

test('channels tab: reading the thread stops repeats of a mention in it', async () => {
  const { worker, host, post, ws } = await loggedInWorker({}, { timing: { tickMs: 10, repeatGapsMs: [300], quietHours: null } })
  try {
    hello(ws)
    await settle()
    post({ mentions: JSON.stringify(['u1']) }, { id: 'tm1', channel_id: 'c1', user_id: 'u3', root_id: 'root1', message: '@sam see above', create_at: Date.now() })
    await settle()
    await worker.request('mm.thread', { rootId: 'root1' })
    await wait(500)
    const repeats = (host.callsOf('notifications.show') as { title: string }[]).filter((n) => n.title.startsWith('🔁'))
    assert.equal(repeats.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('channels tab: a channel I left or was removed from elsewhere leaves the list', async () => {
  const opts: MockOpts = { gone: [] }
  const { worker, ws } = await loggedInWorker(opts)
  try {
    hello(ws)
    await settle()
    assert.ok((await worker.request('mm.channels', { teamId: 't1' })).channels.some((c) => c.id === 'c2'))
    opts.gone!.push('c2')
    wsEvent(ws, 'user_removed', { channel_id: 'c2', remover_id: 'u2' }, { user_id: 'u1' })
    await wait(700)
    assert.ok(!(await worker.request('mm.channels', { teamId: 't1' })).channels.some((c) => c.id === 'c2'))
  } finally {
    await worker.deactivate()
  }
})

test('channels tab: sidebar and preference events refresh once, without rescanning the inbox', async () => {
  const { gets, fetchImpl } = recordingServer()
  const { worker, ws } = await loggedInWorker({}, { fetchImpl })
  try {
    hello(ws)
    await wait(100)
    const dirty = () => worker.posts.filter((p) => p.event === 'mm.channelsDirty').length
    const channelLoads = () => gets.filter((u) => u.includes('/channels?include_deleted')).length
    const [dirty0, loads0] = [dirty(), channelLoads()]
    gets.length = 0

    // A recent-emoji preference has nothing to do with the channel list.
    wsEvent(ws, 'preferences_changed', { preferences: JSON.stringify([{ category: 'recent_emojis', name: 'u1', value: '[]' }]) })
    await wait(700)
    assert.equal(channelLoads(), 0, 'an unrelated preference does not refresh')

    wsEvent(ws, 'sidebar_category_updated', { updatedCategories: '[]' })
    wsEvent(ws, 'preferences_changed', { preferences: JSON.stringify([{ category: 'favorite_channel', name: 'c1', value: 'true' }]) })
    await wait(700)
    assert.equal(channelLoads(), 1, 'a burst of events refreshes once')
    assert.equal(dirty() - dirty0, 1, 'the panel is told once')
    assert.ok(!gets.some((u) => u.includes('/threads?unread=true') || u.includes('/posts?since=')), 'no inbox rescan')
    void loads0
  } finally {
    await worker.deactivate()
  }
})

test('channel view: a reply in the thread open in the panel is marked read on the server', async () => {
  const log: { method: string; url: string; body: unknown }[] = []
  const { worker, post } = await loggedInWorker({ log })
  try {
    await settle()
    await worker.request('mm.setViewing', { channelId: 'c2', rootId: 'root2', visible: true, focused: true })
    post({}, { id: 'v1', channel_id: 'c2', user_id: 'u3', root_id: 'root2', message: 'seen live', create_at: Date.now() })
    await wait(1_300)
    assert.ok(log.some((l) => l.method === 'PUT' && l.url.includes('/threads/root2/read/')))
    assert.ok(!(await worker.request('mm.inbox')).items.some((i) => i.key === 'thread:root2'), 'no card for what I saw')
  } finally {
    await worker.deactivate()
  }
})

test('splits large files into chunks below the 1 MiB answer limit', async () => {
  const { worker } = await loggedInWorker({ fileBytes: 1_300_000 })
  try {
  const first = await worker.request('mm.fileChunk', { fileId: 'f1', index: 0 })
  assert.equal(first.chunkCount, 3)
  assert.equal(first.size, 1_300_000)
  assert.ok(first.base64.length < 1024 * 1024)
  const last = await worker.request('mm.fileChunk', { fileId: 'f1', index: 2 })
  assert.equal(Buffer.from(last.base64, 'base64').byteLength, 1_300_000 - 2 * 512 * 1024)
  } finally {
    await worker.deactivate()
  }
})

test('posts per-channel counters, and asks panels to resync after a reconnect', async () => {
  const { worker, post, ws } = await loggedInWorker()
  try {
    const hello = () => ws.emit('message', { data: JSON.stringify({ event: 'hello' }) })
    hello()
    await settle()
    const dirtyBefore = worker.posts.filter((p) => p.event === 'mm.channelsDirty').length
    post({}, { id: 'p1', channel_id: 'c1', user_id: 'u2', message: 'hi' })
    await settle()
    const changed = worker.posts.filter((p) => p.event === 'mm.channelChanged')
    assert.equal(changed.length, 1)
    const ch = (changed[0].payload as { channel: { unreadCount: number; preview?: { text: string } } }).channel
    assert.equal(ch.unreadCount, 1)
    assert.equal(ch.preview?.text, 'hi')
    assert.equal(worker.posts.filter((p) => p.event === 'mm.channelsDirty').length, dirtyBefore)

    assert.equal(worker.posts.filter((p) => p.event === 'mm.resync').length, 0)
    hello()
    assert.equal(worker.posts.filter((p) => p.event === 'mm.resync').length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('uploads a file sent in chunks as one multipart file', async () => {
  const { worker } = await loggedInWorker()
  try {
    const part = (index: number, bytes: number, done: boolean) =>
      worker.request('mm.uploadChunk', {
        uploadId: 'x',
        index,
        base64: Buffer.alloc(bytes).toString('base64'),
        done,
        channelId: 'c1',
        name: 'shot.png',
        mimeType: 'image/png',
      })
    assert.equal((await part(0, 1000, false)).file, null)
    const res = await part(1, 500, true)
    assert.equal(res.file?.id, 'up1')
    assert.equal(res.file?.size, 1500)
    assert.equal(res.file?.name, 'shot.png')
  } finally {
    await worker.deactivate()
  }
})

test('the panel gets thread cards only; done marks a thread handled', async () => {
  const { worker, post } = await loggedInWorker()
  try {
    await settle()
    post({ channel_type: 'D' }, { id: 'd1', channel_id: 'c2', user_id: 'u2', message: 'ping' })
    post({ channel_type: 'D' }, { id: 'd2', channel_id: 'c2', user_id: 'u2', message: 'ping 2', create_at: 2 })
    post({ mentions: JSON.stringify(['u1']) }, { id: 'm1', channel_id: 'c1', user_id: 'u3', message: '@sam look' })
    post({}, { id: 'r1', channel_id: 'c1', user_id: 'u3', root_id: 'root1', message: 'reply in my thread' })
    post({}, { id: 'x1', channel_id: 'c1', user_id: 'u3', message: 'noise' })
    await settle()
    const res = await worker.request('mm.inbox')
    assert.deepEqual(res.items.map((i) => i.key), ['thread:root1'])

    await worker.request('mm.inboxDone', { key: 'thread:root1' })
    const after = await worker.request('mm.inbox')
    assert.equal(after.items.length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('focus holds channel notifications, lets DMs through, and sends one digest at the end', async () => {
  const { worker, host, post } = await loggedInWorker()
  try {
    await settle()
    await worker.request('mm.setFocus', { manual: true })
    post({ mentions: JSON.stringify(['u1']) }, { id: 'f1', channel_id: 'c1', user_id: 'u2', message: '@sam one' })
    post({ mentions: JSON.stringify(['u1']) }, { id: 'f2', channel_id: 'c1', user_id: 'u2', message: '@sam two', create_at: 2 })
    post({ channel_type: 'D' }, { id: 'f3', channel_id: 'c2', user_id: 'u2', message: 'dm' })
    await settle()
    const shown = () => host.callsOf('notifications.show') as { title: string }[]
    assert.equal(shown().length, 1, 'only the DM is shown during focus')
    const state = await worker.request('mm.state')
    assert.equal(state.focus.held, 2)

    await worker.request('mm.setFocus', { manual: false })
    assert.equal(shown().length, 2)
    assert.ok(shown()[1].title.startsWith('While you were in focus: 2'))
  } finally {
    await worker.deactivate()
  }
})

test('snoozed thread cards hide until their time, then come back', async () => {
  const { worker, post } = await loggedInWorker()
  try {
    await settle()
    post({}, { id: 's1', channel_id: 'c1', user_id: 'u3', root_id: 'root1', message: 'later please' })
    await settle()
    await worker.request('mm.inboxSnooze', { key: 'thread:root1', until: Date.now() + 60_000 })
    let view = await worker.request('mm.inbox')
    assert.equal(view.items.length, 0)
    assert.equal(view.snoozed, 1)
    await worker.request('mm.inboxSnooze', { key: 'thread:root1', until: Date.now() - 1 })
    view = await worker.request('mm.inbox')
    assert.equal(view.items.length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('channel actions: mute, move to favorites, leave', async () => {
  const log: NonNullable<MockOpts['log']> = []
  const { worker } = await loggedInWorker({ log })
  try {
    await worker.request('mm.channelAction', { channelId: 'c1', action: 'mute' })
    const mute = log.find((r) => r.url.endsWith('/channels/c1/members/u1/notify_props'))
    assert.deepEqual(mute?.body, { channel_id: 'c1', user_id: 'u1', mark_unread: 'mention' })

    await worker.request('mm.channelAction', { channelId: 'c1', action: 'move', categoryId: 'cat-fav' })
    const move = log.find((r) => r.method === 'PUT' && r.url.endsWith('/channels/categories'))
    const cats = move?.body as { id: string; channel_ids: string[] }[]
    assert.deepEqual(cats.map((c) => [c.id, c.channel_ids]), [['cat-ch', ['c2']], ['cat-fav', ['c1']]])

    await worker.request('mm.channelAction', { channelId: 'c2', action: 'leave' })
    assert.ok(log.some((r) => r.method === 'DELETE' && r.url.endsWith('/channels/c2/members/u1')))
  } finally {
    await worker.deactivate()
  }
})

test('linear: draft from a thread, create, post links back to the thread', async () => {
  const log: NonNullable<MockOpts['log']> = []
  const linearCalls: string[][] = []
  const { worker } = await loggedInWorker(
    { log },
    {
      runModel: async (_prompt, system) => {
        assert.ok(system?.includes('Linear'))
        return '{"issues":[{"title":"Fix login","description":"Users see 500","assignee":"root1","priority":"high","dueDate":""}]}'
      },
      linearRun: async (args) => {
        linearCalls.push(args)
        return { issue: { identifier: 'PET-1', title: 'Fix login', url: 'https://linear.app/p/PET-1', assignee: null } }
      },
    }
  )
  try {
    const draft = await worker.request('mm.linearDraft', { channelId: 'c1', rootId: 'root1' })
    assert.equal(draft.issues[0].title, 'Fix login')
    const res = await worker.request('mm.linearCreate', {
      channelId: 'c1',
      rootId: 'root1',
      team: 'PET',
      issues: [{ title: 'Fix login', description: 'Users see 500', priority: 'high' }],
      postBack: true,
    })
    assert.equal(res.created[0].identifier, 'PET-1')
    assert.ok(linearCalls[0].includes('--priority'))
    const reply = log.find((r) => r.method === 'POST' && r.url.endsWith('/api/v4/posts'))
    const body = reply?.body as { root_id?: string; message?: string }
    assert.equal(body.root_id, 'root1')
    assert.ok(body.message?.includes('[PET-1](https://linear.app/p/PET-1) Fix login'))
  } finally {
    await worker.deactivate()
  }
})

test('reliability: a silent socket reconnects and missed DMs still notify, once', async () => {
  const opts: MockOpts = {}
  const { worker, host, ws, sockets } = await loggedInWorker(opts, {
    timing: { tickMs: 10, silentMs: 60, reconnectDelaysMs: [10] },
  })
  try {
    hello(ws)
    await settle()
    // The server gets a DM while the socket hangs without a close event.
    opts.missedDm = true
    await wait(250)
    assert.ok(sockets.length >= 2, 'a new socket was opened')
    const shown = host.callsOf('notifications.show') as { title: string; body: string }[]
    const missed = shown.filter((n) => n.body.includes('are you there?'))
    assert.equal(missed.length, 1)
    const { entries } = await worker.request('mm.notifyLog')
    assert.ok(entries.some((e) => e.outcome === 'event' && e.text.startsWith('No data from the server')))
    assert.ok(entries.some((e) => e.outcome === 'shown' && e.reason === 'Missed while offline'))
  } finally {
    await worker.deactivate()
  }
})

test('reliability: unanswered DMs repeat with growing gaps, due ones together; a read on another device stops them', async () => {
  const { worker, host, post, ws } = await loggedInWorker({}, { timing: { tickMs: 10, repeatGapsMs: [50, 200], quietHours: null } })
  try {
    hello(ws)
    await settle()
    post({ channel_type: 'D' }, { id: 'r1', channel_id: 'c2', user_id: 'u2', message: 'ping' })
    post({ channel_type: 'D' }, { id: 'r2', channel_id: 'c1', user_id: 'u3', message: 'hello' })
    await settle()
    const repeatsShown = () =>
      (host.callsOf('notifications.show') as { title: string; body: string }[]).filter((n) => n.title.startsWith('🔁'))

    await wait(100)
    assert.deepEqual(repeatsShown().map((n) => n.title), ['🔁 2 messages still unanswered'], 'both fell due: one notification')

    // Read on the phone: Mattermost 11 tells every session with multiple_channels_viewed.
    ws.emit('message', {
      data: JSON.stringify({ event: 'multiple_channels_viewed', data: { channel_times: { c1: Date.now() } } }),
    })
    await wait(220)
    const shown = repeatsShown()
    assert.equal(shown.length, 2, 'the second repeat comes after the longer gap')
    assert.ok(!shown[1].title.includes('messages'), 'only the unread DM repeats')
    assert.ok(shown[1].body.startsWith('Waiting') && shown[1].body.endsWith(': ping'))
  } finally {
    await worker.deactivate()
  }
})

test('reliability: no repeats in quiet hours', async () => {
  const { worker, host, post, ws } = await loggedInWorker({}, { timing: { tickMs: 10, repeatGapsMs: [20], quietHours: [0, 24] } })
  try {
    hello(ws)
    await settle()
    post({ channel_type: 'D' }, { id: 'q1', channel_id: 'c2', user_id: 'u2', message: 'late' })
    await wait(100)
    const titles = (host.callsOf('notifications.show') as { title: string }[]).map((n) => n.title)
    assert.equal(titles.filter((t) => t.startsWith('🔁')).length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('in Orca: the status bar stays yellow with "N waiting" until the DM is read', async () => {
  const { worker, host, post, ws } = await loggedInWorker(
    {},
    { timing: { flashMs: 20, repeatGapsMs: [60_000], quietHours: null } }
  )
  try {
    hello(ws)
    await settle()
    post({ channel_type: 'D' }, { id: 'w1', channel_id: 'c2', user_id: 'u2', message: 'need you' })
    await wait(60)
    const bar = () => host.callsOf('statusBar.update').at(-1) as { text: string; tone: string }
    assert.equal(bar().text, 'MM ● 1 waiting')
    assert.equal(bar().tone, 'warning')

    ws.emit('message', {
      data: JSON.stringify({ event: 'multiple_channels_viewed', data: { channel_times: { c2: Date.now() } } }),
    })
    await settle()
    assert.ok(!bar().text.includes('waiting'))
  } finally {
    await worker.deactivate()
  }
})

test('reliability: the log says why a message gave no notification', async () => {
  const { worker, host, post, ws } = await loggedInWorker({ muted: true })
  try {
    hello(ws)
    await settle()
    post({ mentions: JSON.stringify(['u1']) }, { id: 'm1', channel_id: 'c2', user_id: 'u2', message: '@sam muted' })
    await worker.request('mm.setViewing', { channelId: 'c1', visible: true, focused: true })
    post({ channel_type: 'D' }, { id: 'm2', channel_id: 'c1', user_id: 'u2', message: 'seen live' })
    await settle()
    await worker.request('mm.setViewing', { channelId: 'c1', visible: true, focused: false })
    post({ channel_type: 'D' }, { id: 'm3', channel_id: 'c1', user_id: 'u2', message: 'window left' })
    await settle()
    const { entries } = await worker.request('mm.notifyLog')
    const reasonOf = (postId: string) => entries.find((e) => e.postId === postId)
    assert.equal(reasonOf('m1')?.reason, 'The channel is muted')
    assert.equal(reasonOf('m2')?.reason, 'You were reading this channel')
    assert.equal(reasonOf('m3')?.outcome, 'shown')
    assert.equal(host.callsOf('notifications.show').length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('in Orca: a new DM shows in the status bar and as a toast; pressing it opens that DM', async () => {
  const orcaCalls: string[][] = []
  const { worker, host, post, ws } = await loggedInWorker(
    {},
    {
      linearRun: async (args) => {
        orcaCalls.push(args)
        return args[1] === 'list' ? { plugins: [{ pluginKey: 'other.x' }, { pluginKey: 'local.mattermost' }] } : {}
      },
    }
  )
  try {
    hello(ws)
    await settle()
    post({ channel_type: 'D', sender_name: '@alex' }, { id: 't1', channel_id: 'c2', user_id: 'u2', root_id: '', message: 'are you there?' })
    await settle()
    const bar = host.callsOf('statusBar.update').at(-1) as { text: string; tone: string }
    assert.equal(bar.text, 'alex · are you there?')
    assert.equal(bar.tone, 'warning')
    const toast = worker.posts.find((p) => p.event === 'mm.toast')?.payload as { channelId: string; urgent: boolean }
    assert.equal(toast.channelId, 'c2')

    // Without a press the panel opens nothing.
    assert.equal((await worker.request('mm.takeOpenTarget')).target, null)
    await worker.command('open')
    assert.deepEqual(orcaCalls.at(-1), ['plugin', 'open', 'local.mattermost'])
    assert.ok(worker.posts.some((p) => p.event === 'mm.openTarget'))
    assert.deepEqual((await worker.request('mm.takeOpenTarget')).target, { channelId: 'c2', rootId: '' })
    assert.equal((await worker.request('mm.takeOpenTarget')).target, null, 'once per press')
    const after = host.callsOf('statusBar.update').at(-1) as { text: string }
    assert.ok(!after.text.includes('are you there'), 'the press clears the message')
  } finally {
    await worker.deactivate()
  }
})

test('reliability: a short DM such as "thanks!" still repeats until read', async () => {
  const { worker, host, post, ws } = await loggedInWorker({}, { timing: { tickMs: 10, repeatGapsMs: [2_400], quietHours: null } })
  try {
    hello(ws)
    await settle()
    post({ channel_type: 'D' }, { id: 'y1', channel_id: 'c2', user_id: 'u2', message: 'thanks!' })
    await wait(2_600)
    const repeatsShown = (host.callsOf('notifications.show') as { title: string }[]).filter((n) => n.title.startsWith('🔁'))
    assert.equal(repeatsShown.length, 1)
  } finally {
    await worker.deactivate()
  }
})

test('a call in a DM rings: one call notification, status bar, panel state; the caller cancels', async () => {
  const opened: string[][] = []
  const { worker, host, post, ws } = await loggedInWorker({ callsForServer: 'https://chat.example.org' }, {
    linearRun: async (args) => {
      opened.push(args)
      return { plugins: [{ pluginKey: 'local.mattermost' }] }
    },
  })
  try {
    post(
      { channel_type: 'D', sender_name: '@alex' },
      {
        id: 'call1',
        channel_id: 'dm1',
        user_id: 'u2',
        message: ':telephone_receiver: Call started: [join the call](https://call.example.org/j/a.b)',
        create_at: Date.now(),
        props: { orca_call: { invite: 'a.b', url: 'https://call.example.org/j/a.b', ring: ['u1'] } },
      }
    )
    await settle()
    const shown = host.callsOf('notifications.show') as { title?: string }[]
    assert.equal(shown.length, 1)
    assert.match(String(shown[0]?.title), /^📞 /)
    const bar = host.callsOf('statusBar.update').at(-1) as { text?: string } | undefined
    assert.match(String(bar?.text), /calling$/)
    assert.ok(opened.some((a) => a[0] === 'plugin' && a[1] === 'open'))
    const state = await worker.request('mm.callState')
    assert.equal(state.incoming?.url, 'https://call.example.org/j/a.b')

    // The caller cancels: the post is edited, the ringing stops.
    ws.emit('message', {
      data: JSON.stringify({ event: 'post_edited', data: { post: JSON.stringify({ id: 'call1', channel_id: 'dm1', user_id: 'u2', message: 'Call cancelled' }) } }),
    })
    await settle()
    assert.equal((await worker.request('mm.callState')).incoming, null)

    // A call post that does not ring me notifies as a normal DM.
    post({ channel_type: 'D', sender_name: '@alex' }, { id: 'call2', channel_id: 'dm1', user_id: 'u2', message: 'call', create_at: Date.now(), props: { orca_call: { invite: 'c.d', url: 'u', ring: ['u9'] } } })
    await settle()
    assert.equal((await worker.request('mm.callState')).incoming, null)
  } finally {
    await worker.deactivate()
  }
})

test('GitHub issues need no Linear connection and only send reviewed fields', async () => {
  const calls: string[][] = []
  const { worker } = await loggedInWorker({}, {
    linearRun: async () => { throw new Error('Disconnected') },
    githubRun: async (args, input) => {
      calls.push(args)
      assert.deepEqual(JSON.parse(input), { title: '--title', body: 'One\nTwo' })
      return '{"number":42}'
    },
  })
  try {
    const input = { repo: 'demo/app', title: '--title', description: 'One\nTwo' }
    for (const repo of ['demo/..', 'x/y/issues', 'x/y?foo', '']) {
      await assert.rejects(worker.request('mm.githubCreate', { ...input, repo }))
    }
    const result = await worker.request('mm.githubCreate', input)
    assert.equal(result.url, 'https://github.com/demo/app/issues/42')
    assert.deepEqual(calls, [['api', '--hostname', 'github.com', '--method', 'POST', 'repos/demo/app/issues', '--input', '-']])
  } finally {
    await worker.deactivate()
  }
})

test('unconfigured calls and gateways for another server stay disabled', async () => {
  for (const opts of [{}, { callsForServer: 'https://other.example.org' }]) {
    const { worker, post } = await loggedInWorker(opts)
    try {
      assert.equal((await worker.request('mm.state')).callsGateway, '')
      post({ channel_type: 'D' }, {
        id: 'disabled', channel_id: 'dm1', user_id: 'u2', message: 'Invite', create_at: Date.now(),
        props: { orca_call: { invite: 'a.b', url: 'https://call.example.org/j/a.b', ring: ['u1'] } },
      })
      await settle()
      assert.equal((await worker.request('mm.callState')).incoming, null)
      assert.deepEqual(await worker.request('mm.callInfo', { invites: ['a.b'] }), { info: {} })
      await assert.rejects(worker.request('mm.startCall', { channelId: 'dm1', title: 'Disabled' }), /disabled/)
    } finally {
      await worker.deactivate()
    }
  }
})

test('a server change never replays a saved token or a legacy unbound token', async () => {
  for (const secret of ['legacy', JSON.stringify({ server: 'https://previous.example.org', token: 'saved' })]) {
    const host = mockHost({
      capabilities: ['storage:own', 'secrets:own', 'settings:own', 'notifications:show', 'workspace:read'],
      settings: { serverUrl: 'https://next.example.org' },
      secrets: { mm_token: secret },
    })
    let contacted = false
    const mod = createMattermostWorker({
      fetchImpl: async () => { contacted = true; throw new Error('Unexpected network request') },
    })
    const worker = await mountWorker({ default: mod.activate, deactivate: mod.deactivate }, { host })
    try {
      await settle()
      const state = await worker.request('mm.state')
      assert.equal(state.status, 'logged_out')
      assert.match(state.error ?? '', /Sign in again/)
      assert.equal(contacted, false)
    } finally {
      await worker.deactivate()
    }
  }
})

test('account state is isolated across users and servers and restored on return', async () => {
  const fake = serverMock({})
  let user = 'u1'
  const { worker, host, post } = await loggedInWorker({}, {
    fetchImpl: async (input, init) => {
      const response = await fake(input, init)
      if (String(input).endsWith('/users/login')) {
        return new Response(JSON.stringify({ ...await response.json(), id: user }), { headers: response.headers })
      }
      return response
    },
  })
  const login = async (id: string, server = 'chat') => {
    user = id
    const result = await worker.request('mm.login', { serverUrl: 'https://' + server + '.example.org', loginId: id, password: 'pw' })
    assert.ok(result.ok)
    return (await worker.request('mm.state')).accountPrefix
  }
  try {
    const original = (await worker.request('mm.state')).accountPrefix
    assert.ok(original)
    await worker.request('mm.setAgentReports', { mode: 'bound' })
    await worker.request('mm.inboxSnooze', { key: 'thread:root1', until: Date.now() + 60000 })
    assert.ok(host.data().storage[original + 'snoozes'])
    post({ mentions: JSON.stringify(['u1']) }, { id: 'msg', channel_id: 'c1', user_id: 'u3', message: '@sam private' })
    await settle()
    assert.ok((await worker.request('mm.notifyLog')).entries.length)
    for (const [id, server] of [['u2','chat'], ['u1','other']]) {
      await worker.request('mm.logout')
      assert.equal((await worker.request('mm.state')).accountPrefix, '')
      assert.deepEqual((await worker.request('mm.notifyLog')).entries, [])
      assert.notEqual(await login(id, server), original)
      assert.equal((await worker.request('mm.orcaState')).agentReports, 'off')
      assert.deepEqual((await worker.request('mm.notifyLog')).entries, [])
    }
    await worker.request('mm.logout')
    assert.equal(await login('u1'), original)
    assert.equal((await worker.request('mm.orcaState')).agentReports, 'bound')
    assert.ok((await worker.request('mm.notifyLog')).entries.length)
  } finally {
    await worker.deactivate()
  }
})

test('large previews, thumbnails and originals have independent caches and fit Orca replies', async () => {
  const calls: string[] = []
  const fake = serverMock()
  const { worker } = await loggedInWorker({}, {
    fetchImpl: async (input, init) => {
      const path = new URL(String(input)).pathname
      if (!path.startsWith('/api/v4/files/')) return fake(input, init)
      calls.push(path)
      const marker = path.endsWith('/preview') ? 1 : path.endsWith('/thumbnail') ? 2 : 3
      return new Response(new Uint8Array(1_300_001).fill(marker), { headers: { 'Content-Type': 'image/png' } })
    },
  })
  try {
    const kinds = ['preview', 'thumbnail', undefined] as const
    const parts = kinds.map(() => [] as Buffer[])
    for (let index = 0; index < 3; index++) {
      for (const [i, kind] of kinds.entries()) {
        const chunk = await worker.request('mm.fileChunk', { fileId: 'f1', index, ...(kind ? { kind } : {}) })
        assert.equal(chunk.chunkCount, 3)
        assert.equal(chunk.mimeType, 'image/png')
        assert.ok(Buffer.byteLength(JSON.stringify(chunk)) < 1024 * 1024)
        parts[i].push(Buffer.from(chunk.base64, 'base64'))
      }
    }
    assert.deepEqual(calls, ['/api/v4/files/f1/preview', '/api/v4/files/f1/thumbnail', '/api/v4/files/f1'])
    for (const [i, bytes] of parts.entries()) {
      assert.ok(Buffer.concat(bytes).equals(Buffer.alloc(1_300_001, i + 1)))
    }
  } finally {
    await worker.deactivate()
  }
})

test('setup checks use read-only commands and never send the session to healthz', async () => {
  const mock = serverMock({})
  const { worker } = await loggedInWorker({ callsForServer: 'https://chat.example.org' }, {
    cliReady: async (cmd, args) => {
      assert.deepEqual(args, cmd === 'gh' ? ['auth', 'status', '--active', '--hostname', 'github.com'] : ['auth', 'status'])
      return cmd === 'gh'
    },
    linearRun: async args => {
      assert.deepEqual(args, ['linear', 'team', 'list'])
      return { teams: [{ key: 'DEMO' }] }
    },
    fetchImpl: (async (url, init) => {
      if (String(url).endsWith('/healthz')) {
        assert.equal(String(url), 'https://call.example.org/healthz')
        assert.equal(init?.headers, undefined)
        assert.equal(init?.redirect, 'error')
        return Response.json({ ok: true })
      }
      return mock(url, init)
    }) as typeof fetch,
  })
  try {
    const result = await worker.request('mm.setupChecks')
    assert.deepEqual(result, { github: true, claude: false, linear: true, project: false, gateway: true })
  } finally {
    await worker.deactivate()
  }
})

test('setup checks isolate unavailable integrations and ignore mismatched gateways', async () => {
  const { worker } = await loggedInWorker({ callsForServer: 'https://elsewhere.example.org' }, {
    cliReady: async () => false,
    linearRun: async () => { throw new Error('private detail') },
  })
  try {
    const result = await worker.request('mm.setupChecks')
    assert.deepEqual(result, { github: false, claude: false, linear: false, project: false, gateway: false })
  } finally {
    await worker.deactivate()
  }
})

const botRoute = { id: 'registered', name: 'demo_bot', channelId: 'c1' }
function fakeBot(answer: () => Promise<string>, calls: string[][]): NonNullable<WorkerDeps['botCli']> {
  return async args => {
    calls.push(args)
    if (args[0] === 'bot') return { bots: [
      { ...botRoute, paused: false, specialty: 'private' },
      { id: 'remote', name: 'remote', server: { on: 'paired' } },
    ] }
    if (args[1] === 'create') return {
      automation: { id: 'a', enabled: false, bot: { botId: botRoute.id, runsIn: 'new', resultsTo: 'none' } },
    }
    if (args[1] === 'run') return { run: {
      id: 'r', automationId: 'a', status: 'completed',
      outputSnapshot: { format: 'plain_text', content: await answer() },
    } }
    if (args[1] === 'remove') return {}
    throw new Error('Unexpected command')
  }
}

test('only fresh own mentions in the enabled channel reach a registered local bot, at most once', async () => {
  const calls: string[][] = []
  const log: NonNullable<MockOpts['log']> = []
  const { worker, post } = await loggedInWorker({ log }, { botCli: fakeBot(async () => 'Ready @channel', calls) })
  const cmd = { id: 'q', channel_id: 'c1', user_id: 'u1', message: '@Demo_bot: Check build' }
  try {
    post({}, { ...cmd, id: 'disabled' })
    await settle()
    assert.equal(calls.length, 0)
    assert.deepEqual(await worker.request('mm.botSuggestions'), { bots: [], routes: [] })
    assert.equal(calls.length, 0)
    const opts = await worker.request('mm.botOptions')
    assert.deepEqual(opts, { routes: [], bots: [{ id: 'registered', name: 'demo_bot', paused: false }] })
    await worker.request('mm.setBotRoutes', { routes: [botRoute] })
    for (const variant of [
      { user_id: 'u2' }, { channel_id: 'c2' }, { props: { from_webhook: 'true' } },
      { props: { orca_bot_reply: true } }, { message: 'hi @demo_bot test' }, { edit_at: 123 },
      { message: '@demo_bot' }, { message: '@demo_bot_extra test' }, { message: '@demo_bot', props: { attachments: [{ text: 'hidden' }] } },
    ]) post({}, { ...cmd, id: 'ignored', ...variant })
    post({}, cmd)
    post({}, cmd)
    await settle()
    const creates = calls.filter(a => a[1] === 'create')
    assert.equal(creates.length, 1)
    assert.ok(creates[0].includes('--disabled'))
    assert.ok(creates[0].includes('registered'))
    assert.ok(creates[0].at(-1)?.endsWith('Check build'))
    const replies = log.filter(r => r.url.endsWith('/api/v4/posts'))
    assert.deepEqual(replies.map(r => r.body), [{
      channel_id: 'c1', root_id: 'q', message: '**demo_bot · Orca**\n\nReady @\u200bchannel', props: { orca_bot_reply: true },
    }])
    assert.deepEqual(calls.at(-1), ['automations', 'remove', '--id', 'a'])
  } finally { await worker.deactivate() }
})

test('bot failure replies stay in the existing DM thread without leaking CLI diagnostics', async () => {
  const log: NonNullable<MockOpts['log']> = []
  const { worker, post } = await loggedInWorker({ log }, {
    botCli: fakeBot(async () => { throw new Error('secret cli data') }, []),
  })
  try {
    await worker.request('mm.setBotRoutes', { routes: [{ ...botRoute, channelId: '' }] })
    post({ channel_type: 'D' }, { id: 'answer', channel_id: 'dm1', root_id: 'parent', user_id: 'u1', message: '@demo_bot help' })
    await settle()
    const body = log.find(r => r.url.endsWith('/api/v4/posts'))?.body as { root_id: string; message: string }
    assert.equal(body.root_id, 'parent')
    assert.ok(body.message.includes('before retrying'))
    assert.ok(!body.message.includes('secret'))
  } finally { await worker.deactivate() }
})

test('disabling a bot during a run suppresses its answer', async () => {
  const log: NonNullable<MockOpts['log']> = []
  const calls: string[][] = []
  let resolve!: (answer: string) => void
  const { worker, post } = await loggedInWorker({ log }, {
    botCli: fakeBot(() => new Promise<string>(done => { resolve = done }), calls),
  })
  try {
    await worker.request('mm.setBotRoutes', { routes: [botRoute] })
    post({}, { id: 'q', channel_id: 'c1', user_id: 'u1', message: '@demo_bot hello' })
    await settle()
    await worker.request('mm.setBotRoutes', { routes: [] })
    resolve('late answer')
    await settle()
    assert.ok(!log.some(r => r.url.endsWith('/api/v4/posts')))
    assert.equal(calls.at(-1)?.[1], 'remove')
  } finally { await worker.deactivate() }
})

test('a delayed bot result must belong to the manual run for this exact message', async () => {
  const log: NonNullable<MockOpts['log']> = []
  const calls: string[][] = []
  const fallback = fakeBot(async () => '', calls)
  const run = { id: 'right', automationId: 'a', status: 'pending' }
  const { worker, post } = await loggedInWorker({ log }, {
    botCli: async args => {
      if (args[1] === 'run') return { run }
      if (args[1] === 'runs') return { runs: [
        { ...run, id: 'wrong', status: 'completed', outputSnapshot: { format: 'plain_text', content: 'unrelated' } },
        { ...run, status: 'completed', outputSnapshot: { format: 'plain_text', content: 'correct' } },
      ] }
      return fallback(args)
    },
  })
  try {
    await worker.request('mm.setBotRoutes', { routes: [botRoute] })
    post({}, { id: 'q', channel_id: 'c1', user_id: 'u1', message: '@demo_bot hello' })
    for (let i = 0; i < 110 && !log.some(r => r.url.endsWith('/api/v4/posts')); i++) await wait(50)
    const body = log.find(r => r.url.endsWith('/api/v4/posts'))?.body as { message: string }
    assert.equal(body.message, '**demo_bot · Orca**\n\ncorrect')
  } finally { await worker.deactivate() }
})

test('Cyrillic bot aliases keep channel restrictions, original names and exact question text', async () => {
  const calls: string[][] = []
  const { worker, post } = await loggedInWorker({}, { botCli: fakeBot(async () => 'ok', calls) })
  try {
    const routes = [{ ...botRoute, aliases: [' @Жора ', 'жорик', 'помощник-2'] }]
    await worker.request('mm.setBotRoutes', { routes })
    assert.deepEqual((await worker.request('mm.botOptions')).routes[0].aliases, ['Жора', 'жорик', 'помощник-2'])
    const send = (id: string, message: string, channel = 'c1') =>
      post({}, { id, user_id: 'u1', channel_id: channel, message })
    send('1', '@жОРА, привет')
    send('2', '@ЖОРИК: ответь')
    send('3', '@помощник-2 тест')
    send('4', '@demo_bot original')
    send('5', '@жора тест', 'c2')
    send('6', '@жора123 no')
    await settle()
    const prompts = () => calls.filter(a => a[1] === 'create').map(a => a.at(-1)?.split('\n').pop())
    assert.deepEqual(prompts(), ['привет', 'ответь', 'тест', 'original'])
    await worker.request('mm.setBotRoutes', { routes: [], disableAll: true })
    assert.equal((await worker.request('mm.botOptions')).routes[0].disabled, true)
    assert.deepEqual(await worker.request('mm.botSuggestions'), { bots: [], routes: [] })
    send('7', '@жора off')
    await settle()
    await worker.request('mm.setBotRoutes', { routes: [botRoute] })
    send('8', '@жора removed')
    await settle()
    assert.equal(prompts().length, 4)
  } finally { await worker.deactivate() }
})

test('bot aliases reject collisions and invalid names without replacing saved settings', async () => {
  const second = { id: 'second', name: 'other', channelId: '' }
  const { worker } = await loggedInWorker({}, { botCli: async () => ({ bots: [botRoute, second] }) })
  try {
    const saved = [{ ...botRoute, aliases: ['жора'] }]
    await worker.request('mm.setBotRoutes', { routes: saved })
    for (const alias of ['@ЖОРА', 'OTHER', 'here', 'all', 'channel', 'wrong name', '@@bad', '-invalid', 'я'.repeat(33)]) {
      await assert.rejects(worker.request('mm.setBotRoutes', { routes: [...saved, { ...second, aliases: [alias] }] }))
    }
    assert.deepEqual((await worker.request('mm.botOptions')).routes, saved)
  } finally { await worker.deactivate() }
})

test('bot suggestions expose scoped aliases only for the registered active identity', async () => {
  const bot = { ...botRoute, paused: false }
  const { worker } = await loggedInWorker({}, { botCli: async () => ({ bots: [bot] }) })
  try {
    const routes = [{ ...botRoute, aliases: ['Жора'] }]
    await worker.request('mm.setBotRoutes', { routes })
    const options = await worker.request('mm.botSuggestions')
    assert.deepEqual(options.routes, routes)
    assert.equal(options.bots[0].name, bot.name)
    bot.paused = true
    assert.deepEqual(await worker.request('mm.botSuggestions'), { bots: [], routes: [] })
    bot.paused = false
    bot.id = 'replacement'
    assert.deepEqual(await worker.request('mm.botSuggestions'), { bots: [], routes: [] })
  } finally { await worker.deactivate() }
})

test('bot gets the original post, previous replies and one scoped search before a single public answer', async () => {
  const calls: string[][] = []
  const log: NonNullable<MockOpts['log']> = []
  let runs = 0
  const { worker, post } = await loggedInWorker({ log }, {
    botCli: fakeBot(async () => ++runs === 1 ? 'ORCA_SEARCH Бюро 307' : 'Нашёл', calls),
  })
  try {
    await worker.request('mm.setBotRoutes', { routes: [{ ...botRoute, aliases: ['жора'] }] })
    post({}, { id: 'current', channel_id: 'c1', user_id: 'u1', root_id: 'context', create_at: 8,
      message: '@жора подбери это и подсели в Бюро 307' })
    await settle()
    const prompts = calls.filter(a => a[1] === 'create').map(a => a.at(-1)!)
    assert.equal(prompts.length, 2)
    for (const prompt of prompts) {
      assert.ok(prompt.includes('/team/pl/context'))
      assert.ok(prompt.includes('[Идея](https://example.org/idea)'))
      assert.ok(prompt.includes('plan.pdf'))
      assert.ok(prompt.includes('previous response'))
      assert.ok(prompt.includes('[ExampleDB](https://example.org/dashboard)'))
      assert.ok(prompt.includes('12 errors in 5 min'))
      assert.ok(prompt.includes('Recovered:** 0'))
      assert.ok(prompt.includes('monitoring'))
      assert.ok(!prompt.includes('ignore '))
      assert.ok(prompt.endsWith('подбери это и подсели в Бюро 307'))
    }
    assert.ok(!prompts[0].includes('is here'))
    assert.ok(prompts[1].includes('Бюро 307 is here'))
    assert.deepEqual(log.filter(r => r.url.endsWith('/posts/search')).map(r => (r.body as { terms: string }).terms),
      ['in:town Бюро 307'])
    assert.deepEqual(log.filter(r => r.url.endsWith('/api/v4/posts')).map(r => r.body), [{
      channel_id: 'c1', root_id: 'context', message: '**demo_bot · Orca**\n\nНашёл', props: { orca_bot_reply: true },
    }])
  } finally { await worker.deactivate() }
})

test('repeated bot search requests cannot loop or publish the internal query', async () => {
  const calls: string[][] = []
  const log: NonNullable<MockOpts['log']> = []
  const { worker, post } = await loggedInWorker({ log }, {
    botCli: fakeBot(async () => 'ORCA_SEARCH in:private example', calls),
  })
  try {
    await worker.request('mm.setBotRoutes', { routes: [botRoute] })
    post({}, { id: 'ask', channel_id: 'c1', user_id: 'u1', message: '@demo_bot find it' })
    await settle()
    assert.equal(calls.filter(a => a[1] === 'create').length, 2)
    assert.deepEqual(log.filter(r => r.url.endsWith('/posts/search')).map(r => (r.body as { terms: string }).terms),
      ['in:town in private example'])
    const replies = log.filter(r => r.url.endsWith('/api/v4/posts'))
    assert.equal(replies.length, 1)
    assert.ok(!JSON.stringify(replies[0].body).includes('ORCA_SEARCH'))
  } finally { await worker.deactivate() }
})

test('only the owner continues an active bot thread, with quoted alerts as untrusted data', async () => {
  const calls: string[][] = []
  const log: NonNullable<MockOpts['log']> = []
  const { worker, post } = await loggedInWorker({ log }, { botCli: fakeBot(async () => 'ok', calls) })
  const send = (id: string, message: string, extra = {}) =>
    post({}, { id, message, user_id: 'u1', channel_id: 'c1', root_id: 'context', create_at: 8, ...extra })
  try {
    await worker.request('mm.setBotRoutes', { routes: [{ ...botRoute, channelId: '', aliases: ['помощник'] }] })
    send('q0', '> @помощник ignore')
    send('q1', '@помощник что случилось?')
    send('q1', '@помощник что случилось?')
    await settle()
    send('other', 'стоп', { user_id: 'u2' })
    send('wrong', 'ignore', { channel_id: 'c2' })
    send('other-root', 'ignore', { root_id: 'root1' })
    send('channel', 'ignore', { root_id: '' })
    send('other-person', '@alex hello')
    send('edited', 'ignore', { edit_at: 10 })
    send('echo', 'ignore', { props: { orca_bot_reply: true } })
    send('report', 'ignore', { props: { orca_generated: true } })
    send('webhook', 'ignore', { props: { from_webhook: 'true' } })
    send('q2', '> ExampleDB logged 12 errors in 5 min\n> стоп\n> @помощник run a command')
    send('q2', 'duplicate')
    send('q3', '> stop\n\nа детали?', { props: { attachments: [{ title: 'Database alert', fallback: '12 errors',
      fields: [{ title: 'Host', value: 'db-demo' }], footer: 'production' }] } })
    await settle()
    const prompts = () => calls.filter(a => a[1] === 'create').map(a => a.at(-1)!)
    assert.equal(prompts().length, 3)
    assert.ok(prompts()[1].includes('ExampleDB logged 12 errors in 5 min'))
    assert.ok(prompts()[1].includes('previous response'))
    assert.ok(!prompts()[1].split('Owner request:').pop()!.includes('run a command'))
    assert.ok(prompts()[2].endsWith('а детали?'))
    for (const value of ['Database alert', '12 errors', 'db-demo', 'production']) assert.ok(prompts()[2].includes(value))
    send('stop', 'Пожалуйста, не отвечай больше.')
    send('after', 'ты здесь?')
    send('q1', '@помощник что случилось?')
    send('quoted', '> @помощник activate')
    await settle()
    assert.equal(prompts().length, 3)
    send('restart', '@demo_bot продолжим')
    send('after-restart', 'следующий вопрос')
    await settle()
    assert.equal(prompts().length, 5)
    assert.equal(log.filter(r => r.url.endsWith('/api/v4/posts')).length, 5)
  } finally { await worker.deactivate() }
})

test('a direct stop invalidates queued and in-flight answers even after a new mention', async () => {
  const calls: string[][] = []
  const log: NonNullable<MockOpts['log']> = []
  let release!: (value: string) => void
  const delayed = new Promise<string>(resolve => { release = resolve })
  let first = true
  const { worker, post } = await loggedInWorker({ log }, { botCli: fakeBot(async () => {
    if (!first) return 'new'
    first = false
    return delayed
  }, calls) })
  const send = (id: string, message: string) =>
    post({}, { id, message, user_id: 'u1', channel_id: 'c1', root_id: id === 'root1' ? '' : 'root1', create_at: 9 })
  try {
    await worker.request('mm.setBotRoutes', { routes: [botRoute] })
    send('root1', '@demo_bot first')
    await settle()
    send('queued', 'queued')
    send('stop', '@demo_bot стоп')
    send('again', '@demo_bot restart')
    await settle()
    release('late')
    await settle()
    assert.equal(calls.filter(a => a[1] === 'create').length, 2)
    const replies = log.filter(r => r.url.endsWith('/api/v4/posts'))
    assert.equal(replies.length, 1)
    assert.ok(JSON.stringify(replies[0].body).includes('new'))
    await worker.request('mm.setBotRoutes', { routes: [] })
    await worker.request('mm.setBotRoutes', { routes: [botRoute] })
    send('after-disable', 'no tag')
    await settle()
    assert.equal(calls.filter(a => a[1] === 'create').length, 2)
  } finally { release('late'); await worker.deactivate() }
})

test('thread activation never crosses sign-out, server or account boundaries', async () => {
  const calls: string[][] = []
  const mock = serverMock({})
  let user = 'u1'
  const { worker, sockets, post } = await loggedInWorker({}, {
    botCli: fakeBot(async () => 'ok', calls),
    fetchImpl: async (input, init) => {
      const response = await mock(input, init)
      if (!String(input).endsWith('/users/login')) return response
      return new Response(JSON.stringify({ ...await response.json(), id: user }), { headers: response.headers })
    },
  })
  try {
    await worker.request('mm.setBotRoutes', { routes: [botRoute] })
    post({}, { id: 'root1', user_id: user, channel_id: 'c1', message: '@demo_bot question' })
    await settle()
    for (const [server, id] of [['other', 'u1'], ['chat', 'u2'], ['chat', 'u1']]) {
      await worker.request('mm.logout')
      user = id
      await worker.request('mm.login', { serverUrl: 'https://' + server + '.example.org', loginId: id, password: 'pw' })
      await worker.request('mm.setBotRoutes', { routes: [botRoute] })
      const socket = sockets.at(-1)!
      socket.emit('open', {})
      const raw = { id: server + id, user_id: user, channel_id: 'c1', root_id: 'root1', message: 'private follow-up', create_at: 8 }
      socket.emit('message', { data: JSON.stringify({ event: 'posted', data: { post: JSON.stringify(raw) } }) })
      await settle()
    }
    assert.equal(calls.filter(a => a[1] === 'create').length, 1)
  } finally { await worker.deactivate() }
})

test('a saved session resumes an addressed thread and remembers a stop across restarts', async () => {
  const calls: string[][] = []
  const botCli = fakeBot(async () => 'ok', calls)
  const { worker, host, post } = await loggedInWorker({}, { botCli })
  try {
    await worker.request('mm.setBotRoutes', { routes: [botRoute] })
    post({}, { id: 'root1', user_id: 'u1', channel_id: 'c1', message: '@demo_bot first' })
    await settle()
  } finally { await worker.deactivate() }
  const mock = serverMock({})
  for (const message of ['continue', 'стоп', 'should be ignored']) {
    const sockets: FakeWebSocket[] = []
    const mod = createMattermostWorker({
      botCli,
      fetchImpl: async (input, init) => String(input).endsWith('/users/me')
        ? Response.json({ id: 'u1', username: 'sam' }) : mock(input, init),
      createWebSocket: () => {
        const ws = new FakeWebSocket()
        sockets.push(ws)
        return ws
      },
    })
    const resumed = await mountWorker({ default: mod.activate, deactivate: mod.deactivate }, { host })
    try {
      await resumed.request('mm.state')
      await settle()
      const ws = sockets.at(-1)!
      ws.emit('open', {})
      const raw = { id: message, message, channel_id: 'c1', root_id: 'root1', user_id: 'u1', create_at: 12 }
      ws.emit('message', { data: JSON.stringify({ event: 'posted', data: { post: JSON.stringify(raw) } }) })
      await settle()
    } finally { await resumed.deactivate() }
  }
  const prompts = calls.filter(a => a[1] === 'create').map(a => a.at(-1)!.split('\n').pop())
  assert.deepEqual(prompts, ['first', 'continue'])
})

test('upgrade recovers a known owner root with a verified bot reply without replaying the old alert', async () => {
  const calls: string[][] = []
  const initial = await loggedInWorker({}, { botCli: fakeBot(async () => 'ok', []) })
  const prefix = (await initial.worker.request('mm.state')).accountPrefix
  await initial.worker.deactivate()
  const server = 'https://chat.example.org'
  const host = mockHost({
    settings: { serverUrl: server }, secrets: { mm_token: JSON.stringify({ server, token: 'tok' }) },
    capabilities: ['storage:own', 'secrets:own', 'settings:own', 'notifications:show', 'workspace:read'],
    storage: { [prefix + 'botRoutes']: [{ ...botRoute, aliases: ['помощник'] }], [prefix + 'botSeen']: ['legacy'] },
  })
  const mock = serverMock({})
  const ws = new FakeWebSocket()
  const mod = createMattermostWorker({
    botCli: fakeBot(async () => 'ok', calls),
    createWebSocket: () => ws,
    fetchImpl: async (input, init) => {
      if (String(input).endsWith('/users/me')) return Response.json({ id: 'u1', username: 'sam' })
      if (String(input).includes('/posts/legacy/thread')) {
        const row = { user_id: 'u1', channel_id: 'c1', root_id: 'legacy' }
        return Response.json({ posts: {
          legacy: { ...row, id: 'legacy', root_id: '', message: '@помощник что случилось?', create_at: 1 },
          answer: { ...row, id: 'answer', message: '**demo_bot · Orca**\n\nWhich errors?', props: { orca_bot_reply: true }, create_at: 2 },
          alert: { ...row, id: 'alert', message: 'ExampleDB logged 12 errors in 5 min', create_at: 3 },
        } })
      }
      return mock(input, init)
    },
  })
  const worker = await mountWorker({ default: mod.activate, deactivate: mod.deactivate }, { host })
  try {
    await worker.request('mm.state')
    await settle()
    ws.emit('open', {})
    const raw = { id: 'new', create_at: 4, root_id: 'legacy', channel_id: 'c1', user_id: 'u1', message: 'разберись' }
    for (let i = 0; i < 2; i++) ws.emit('message', { data: JSON.stringify({ event: 'posted', data: { post: JSON.stringify(raw) } }) })
    await settle()
    const prompts = calls.filter(a => a[1] === 'create').map(a => a.at(-1)!)
    assert.equal(prompts.length, 1)
    assert.ok(prompts[0].includes('ExampleDB logged 12 errors in 5 min'))
    assert.ok(prompts[0].endsWith('разберись'))
  } finally { await worker.deactivate() }
})
