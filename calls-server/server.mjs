// Standalone example for a single Mattermost installation. Bind only behind HTTPS.
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk'

function origin(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.origin !== value) throw Error('Expected an HTTPS origin without a trailing slash')
  return url.origin
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return null
  let text = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    text += chunk
    if (text.length > 4096) return null
  }
  try { return JSON.parse(text) } catch { return null }
}

export function gateway(env, { fetcher = fetch, rooms, now = () => Math.floor(Date.now() / 1000) } = {}) {
  const mm = origin(env.MM_URL)
  const site = origin(env.CALLS_URL)
  const media = origin(env.LIVEKIT_URL)
  const { LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret, INVITE_SECRET: signingKey } = env
  if (!key || !secret || !/^[a-f0-9]{64}$/i.test(signingKey ?? '') || signingKey === secret) {
    throw Error('Missing LiveKit credentials or invalid independent invite secret')
  }
  rooms ??= new RoomServiceClient(media, key, secret)
  const sign = data => createHmac('sha256', signingKey).update(data).digest('base64url')
  function verify(invite) {
    if (!/^[\w-]{1,2048}\.[\w-]{43}$/.test(invite ?? '')) return null
    const [data, sig] = invite.split('.')
    if (!timingSafeEqual(Buffer.from(sig), Buffer.from(sign(data)))) return null
    const claims = JSON.parse(Buffer.from(data, 'base64url').toString())
    return claims.exp > now() ? claims : null
  }
  const assets = new Map([
    ['/room.js', ['text/javascript', readFileSync(new URL('./dist/room.js', import.meta.url))]],
    ['/room.css', ['text/css', readFileSync(new URL('./dist/room.css', import.meta.url))]],
  ])
  const page = readFileSync(new URL('./index.html', import.meta.url))

  return createServer(async (req, res) => {
    function send(status, value, type = 'application/json') {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': `default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${media} ${media.replace('https:', 'wss:')}; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:`,
      })
      res.end(type === 'application/json' ? JSON.stringify(value) : value)
    }
    try {
      const url = new URL(req.url, site)
      const path = url.pathname
      if (req.method === 'GET') {
        if (assets.has(path)) {
          const [type, data] = assets.get(path)
          return send(200, data, type)
        }
        if (path === '/healthz') {
          await rooms.listRooms(['gateway-health-check'])
          return send(200, { ok: true })
        }
        if (path.startsWith('/j/')) {
          return verify(path.slice(3)) ? send(200, page, 'text/html') : send(410, 'Invalid or expired invite', 'text/plain')
        }
        if (path === '/api/calls/status') {
          const claims = verify(url.searchParams.get('invite'))
          if (!claims) return send(200, { valid: false, participants: [] })
          let users
          try {
            users = await rooms.listParticipants(claims.room)
          } catch (err) {
            if (err.status !== 404 && err.code !== 'not_found') throw err
            users = []
          }
          return send(200, { valid: true, participants: users.map(p => ({ name: p.name || 'Guest' })) })
        }
      }
      if (req.method === 'POST' && path === '/api/calls') {
        const auth = req.headers.authorization
        if (!auth?.startsWith('Bearer ')) return send(401, { error: 'Sign in required' })
        const body = await readBody(req)
        if (typeof body?.channelId !== 'string' || !/^[a-z0-9]{26}$/.test(body.channelId)) {
          return send(400, { error: 'Invalid channel' })
        }
        const get = route => fetcher(mm + '/api/v4/' + route, {
          headers: { Authorization: auth }, redirect: 'error', signal: AbortSignal.timeout(6000),
        })
        const me = await get('users/me')
        if (!me.ok) return send(401, { error: 'Sign in required' })
        const { id } = await me.json()
        if (!/^[a-z0-9]{26}$/.test(id)) return send(403, { error: 'Invalid account' })
        const member = await get(`channels/${body.channelId}/members/${id}`)
        const info = member.ok && await member.json()
        if (info.user_id !== id || info.channel_id !== body.channelId) return send(403, { error: 'Channel access required' })
        // The link is a bearer credential. Keep user IDs, channel IDs and titles out of it.
        const data = Buffer.from(JSON.stringify({ room: randomBytes(18).toString('hex'), exp: now() + 3600 })).toString('base64url')
        return send(200, { url: `${site}/j/${data}.${sign(data)}` })
      }
      if (req.method === 'POST' && path === '/api/join') {
        const body = await readBody(req)
        const claims = typeof body?.invite === 'string' && verify(body.invite)
        if (!claims) return send(410, { error: 'Invalid or expired invite' })
        const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : ''
        if (!name) return send(400, { error: 'Enter your name' })
        const token = new AccessToken(key, secret, {
          identity: randomUUID(), name, ttl: Math.max(1, Math.min(300, claims.exp - now())),
        })
        token.addGrant({ roomJoin: true, room: claims.room })
        return send(200, { token: await token.toJwt(), serverUrl: media.replace('https:', 'wss:') })
      }
      send(404, { error: 'Not found' })
    } catch {
      send(502, { error: 'Gateway request failed' })
    }
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  gateway(process.env).listen(8090, '127.0.0.1')
}
