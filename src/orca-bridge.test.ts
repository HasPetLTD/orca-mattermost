import type { OrcaWorkerApi } from 'orca/worker'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { MattermostClient } from './mm-client'
import { createOrcaBridge, type BridgeDeps } from './orca-bridge'

const CAPS = [
  'storage:own',
  'settings:own',
  'workspace:read',
  'workspace:create',
  'agent:read',
  'agent:launch',
  'terminal:read',
]
const EVENTS = ['workspace.changed', 'agent.status.changed']
const ME = { id: 'u1', username: 'me', firstName: '', lastName: '', nickname: '', displayName: 'Me' }
const WS_ROW = {
  id: 'ws1',
  kind: 'worktree' as const,
  name: 'Feature',
  projectId: 'p1',
  path: '/repo/feature',
  branch: 'feat/x',
  hostId: 'local',
}

async function mountBridge(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, extra: Partial<BridgeDeps> = {}) {
  const host = mockHost({ capabilities: CAPS })
  host.respond('workspace.readContext', { workspaceId: 'ws1', branch: 'feat/x', displayName: 'Feature', terminals: [] })
  host.respond('workspace.list', { workspaces: [WS_ROW], truncated: false })
  const gitCalls: string[][] = []
  const worker = await mountWorker(
    {
      default: (orca: OrcaWorkerApi) =>
        createOrcaBridge({
          orca,
          client: new MattermostClient(((u: RequestInfo | URL, i?: RequestInit) => fetchImpl(String(u), i)) as typeof fetch),
          getSession: () => ({ serverUrl: 'https://chat.test', token: 't', me: ME }),
          getChannel: () => undefined,
          getTeamName: () => 'team',
          getUserName: async (id) => (id === 'u2' ? 'Alex' : 'Me'),
          runGit: async (_cwd, args) => {
            gitCalls.push(args)
            return args.includes('--stat') ? ' a.ts | 2 +-\n' : 'diff --git a/a.ts b/a.ts\n+new\n'
          },
          runOrca: async () => {
            throw new Error('unexpected orca call')
          },
          findPr: async () => null,
          ...extra,
        }).register(),
    },
    { host, events: EVENTS }
  )
  return { worker, host, gitCalls }
}

const noFetch = async () => new Response('{}', { status: 404 })

test('binds a channel to the focused worktree and reports it on switch', async () => {
  const { worker } = await mountBridge(noFetch)
  try {
    const state = await worker.request('mm.bindChannel', { channelId: 'c9' })
    assert.deepEqual(state.bindings, { ws1: 'c9' })
    await worker.emit('workspace.changed', {
      context: { workspaceId: 'ws1', branch: 'feat/x', displayName: 'Feature', terminals: [] },
    })
    const last = worker.posts.filter((p) => p.event === 'mm.workspaceChanged').at(-1)
    assert.equal((last?.payload as { channelId: string }).channelId, 'c9')
  } finally {
    await worker.deactivate()
  }
})

test('builds branch and git diff context for the focused worktree', async () => {
  const { worker, gitCalls } = await mountBridge(noFetch)
  try {
    assert.equal((await worker.request('mm.context', { kind: 'branch' })).text, '`Feature` (`feat/x`)')
    const diff = await worker.request('mm.context', { kind: 'diff' })
    assert.ok(diff.text.startsWith('```diff\n'))
    assert.deepEqual(gitCalls.at(-1), ['diff', 'HEAD'])
  } finally {
    await worker.deactivate()
  }
})

test('starts a worktree with an agent and the thread as its prompt', async () => {
  const fetchImpl = async (url: string) => {
    if (url.endsWith('/api/v4/posts/r1/thread?perPage=80')) {
      return new Response(
        JSON.stringify({
          order: ['r1', 'p2'],
          posts: {
            r1: { id: 'r1', channel_id: 'c1', user_id: 'u2', message: 'Fix the login bug', create_at: 1 },
            p2: { id: 'p2', channel_id: 'c1', user_id: 'u1', root_id: 'r1', message: 'On it', create_at: 2 },
          },
        }),
        { status: 200 }
      )
    }
    return new Response('{}', { status: 404 })
  }
  const { worker, host } = await mountBridge(fetchImpl)
  host.respond('workspace.create', { workspaceId: 'ws-new' })
  try {
    const res = await worker.request('mm.startTask', {
      rootId: 'r1',
      projectId: 'p1',
      agent: 'claude',
      name: 'login-bug',
    })
    assert.equal(res.workspaceId, 'ws-new')
    const call = host.callsOf('workspace.create').at(-1) as { prompt: string; agent: string; name: string }
    assert.equal(call.agent, 'claude')
    assert.equal(call.name, 'login-bug')
    assert.ok(call.prompt.includes('https://chat.test/team/pl/r1'))
    assert.ok(call.prompt.includes('Alex: Fix the login bug\nMe: On it'))
  } finally {
    await worker.deactivate()
  }
})

test('posts an agent report to my DM after a long run, only when enabled', async () => {
  const posted: { channel_id: string; message: string }[] = []
  const fetchImpl = async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/v4/channels/direct')) {
      return new Response(JSON.stringify({ id: 'dm-self', team_id: '', type: 'D', name: 'u1__u1' }), { status: 201 })
    }
    if (url.endsWith('/api/v4/posts')) {
      posted.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ id: 'x', channel_id: 'dm-self', user_id: 'u1' }), { status: 201 })
    }
    return new Response('{}', { status: 404 })
  }
  const { worker, host } = await mountBridge(fetchImpl)
  host.respond('agents.list', {
    agents: [{ terminalId: 't1', title: null, agent: 'claude', state: 'done', stateStartedAt: 0 }],
  })
  const run = async () => {
    const base = { workspaceId: 'ws1', paneKey: 'k1', terminalId: 't1', title: 'Refactor auth' }
    await worker.emit('agent.status.changed', { ...base, state: 'working', receivedAt: 1_000 })
    await worker.emit('agent.status.changed', { ...base, state: 'done', receivedAt: 1_000 + 5 * 60_000 })
    await new Promise((r) => setTimeout(r, 20))
  }
  try {
    await run()
    assert.equal(posted.length, 0)

    await worker.request('mm.setAgentReports', { mode: 'dm' })
    await run()
    assert.equal(posted.length, 1)
    assert.equal(posted[0].channel_id, 'dm-self')
    assert.ok(posted[0].message.includes('✅ Agent **claude** finished: Refactor auth'))
    assert.ok(posted[0].message.includes('`feat/x`'))
    assert.ok(posted[0].message.includes('5 min'))
  } finally {
    await worker.deactivate()
  }
})

test('a task from a thread links its Linear issue and answers in the thread with the PR', async () => {
  const posted: { channel_id: string; message: string; root_id?: string }[] = []
  const orcaCalls: { args: string[]; stdin?: string }[] = []
  const fetchImpl = async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/v4/posts/r1/thread?perPage=80')) {
      return new Response(
        JSON.stringify({
          order: ['r1', 'p2'],
          posts: {
            r1: { id: 'r1', channel_id: 'c1', user_id: 'u2', message: 'Fix the login bug', create_at: 1 },
            p2: { id: 'p2', channel_id: 'c1', user_id: 'u1', root_id: 'r1', message: '📋 Created in Linear:\n- [PET-7](https://linear.app/example/issue/PET-7/fix-login) Fix login', create_at: 2 },
          },
        }),
        { status: 200 }
      )
    }
    if (url.endsWith('/api/v4/posts')) {
      posted.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ id: 'x', channel_id: 'c1', user_id: 'u1' }), { status: 201 })
    }
    return new Response('{}', { status: 404 })
  }
  const { worker, host } = await mountBridge(fetchImpl, {
    runOrca: async (args, stdin) => {
      orcaCalls.push({ args, stdin })
      return {}
    },
    findPr: async (cwd, branch) => (cwd === '/repo/login' && branch === 'login-bug' ? { number: 12, title: 'Fix login', url: 'https://github.com/o/r/pull/12', state: 'OPEN' } : null),
  })
  host.respond('workspace.create', { workspaceId: 'ws-new' })
  host.respond('workspace.list', {
    workspaces: [WS_ROW, { ...WS_ROW, id: 'ws-new', name: 'login-bug', path: '/repo/login', branch: 'login-bug' }],
    truncated: false,
  })
  host.respond('agents.list', { agents: [] })
  try {
    await worker.request('mm.startTask', { rootId: 'r1', projectId: 'p1', agent: 'claude', name: 'login-bug' })
    assert.deepEqual(orcaCalls[0].args, ['worktree', 'set', '--worktree', 'path:/repo/login', '--linear-issue', 'PET-7'])

    const base = { workspaceId: 'ws-new', paneKey: 'k9', terminalId: 't9', title: 'Fix login' }
    await worker.emit('agent.status.changed', { ...base, state: 'working', receivedAt: 1_000 })
    await worker.emit('agent.status.changed', { ...base, state: 'done', receivedAt: 1_000 + 3 * 60_000 })
    await new Promise((r) => setTimeout(r, 20))

    assert.equal(posted.length, 1, 'reports go to the thread even with agent reports off')
    assert.equal(posted[0].channel_id, 'c1')
    assert.equal(posted[0].root_id, 'r1')
    assert.ok(posted[0].message.includes('PR: [#12 Fix login](https://github.com/o/r/pull/12) · open'))
    assert.ok(posted[0].message.includes('Linear: PET-7'))
    assert.deepEqual(orcaCalls[1].args, ['linear', 'comment', 'add', 'PET-7', '--body-file', '-'])
    assert.ok(orcaCalls[1].stdin?.includes('Thread: https://chat.test/team/pl/r1'))
  } finally {
    await worker.deactivate()
  }
})
