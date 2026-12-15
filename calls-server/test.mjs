import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { TokenVerifier } from 'livekit-server-sdk'
import { gateway } from './server.mjs'

const env = {
  MM_URL: 'https://chat.example.org', CALLS_URL: 'https://calls.example.org',
  LIVEKIT_URL: 'https://media.example.org', LIVEKIT_API_KEY: 'example',
  LIVEKIT_API_SECRET: 's'.repeat(48), INVITE_SECRET: 'a'.repeat(64),
}
const channelId = 'c'.repeat(26)
const user = 'u'.repeat(26)

test('refuse insecure upstream configuration', () => {
  assert.throws(() => gateway({ ...env, MM_URL: 'http://chat.example.org' }))
  assert.throws(() => gateway({ ...env, INVITE_SECRET: '' }))
})

test('create, join and inspect a room with fake services', async t => {
  let time = 1000
  let member = false
  let room
  const server = gateway(env, {
    now: () => time,
    fetcher: async (url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer dummy')
      assert.equal(options.redirect, 'error')
      if (url === env.MM_URL + '/api/v4/users/me') return Response.json({ id: user })
      assert.equal(url, env.MM_URL + '/api/v4/channels/' + channelId + '/members/' + user)
      return member ? Response.json({ user_id: user, channel_id: channelId }) : new Response(null, { status: 403 })
    },
    rooms: {
      listRooms: async () => [],
      listParticipants: async name => {
        if (!room) throw Object.assign(Error(), { status: 404 })
        assert.equal(name, room)
        return [{ name: 'Alex', identity: 'private' }]
      },
    },
  })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const post = (path, data, signed = false) => fetch(base + path, {
    method: 'POST', body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json', ...(signed && { Authorization: 'Bearer dummy' }) },
  })
  const create = () => post('/api/calls', { channelId, title: 'Private' }, true)
  assert.equal((await fetch(base + '/healthz')).status, 200)
  assert.equal((await post('/api/calls', { channelId })).status, 401)
  assert.equal((await create()).status, 403)
  member = true
  const { url } = await (await create()).json()
  assert.ok(url.startsWith(env.CALLS_URL + '/j/'))
  const invite = url.split('/j/')[1]
  assert.match(invite, /^[\w-]+\.[\w-]+$/)
  const status = async () => (await fetch(base + '/api/calls/status?invite=' + invite)).json()
  assert.deepEqual(await status(), { valid: true, participants: [] })
  assert.equal((await fetch(base + '/j/' + invite)).status, 200)
  const join = code => post('/api/join', { invite: code, name: 'Alex' })
  assert.equal((await join('A' + invite)).status, 410)
  const { token, serverUrl } = await (await join(invite)).json()
  assert.equal(serverUrl, 'wss://media.example.org')
  const claims = await new TokenVerifier(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET).verify(token)
  room = JSON.parse(Buffer.from(invite.split('.')[0], 'base64url')).room
  assert.equal(claims.video.room, room)
  assert.equal(claims.video.roomJoin, true)
  assert.deepEqual(await status(), { valid: true, participants: [{ name: 'Alex' }] })
  time += 3600
  assert.equal((await join(invite)).status, 410)
  assert.deepEqual(await status(), { valid: false, participants: [] })
})
