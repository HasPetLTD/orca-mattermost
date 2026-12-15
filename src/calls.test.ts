import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CALL_PROP, RING_MS, createRinger, type CallState } from './calls'

function setup(participants: number | null = 1) {
  let t = 1_000_000
  const edits: string[] = []
  const declines: string[] = []
  const rings: string[] = []
  let last: CallState = { incoming: null, outgoing: null }
  const count = { value: participants }
  const ringer = createRinger({
    participants: async () => count.value,
    editPost: async (_id, message) => void edits.push(message),
    decline: async (id) => void declines.push(id),
    ring: (call) => void rings.push(call.fromName),
    changed: (s) => (last = s),
    now: () => t,
  })
  return { ringer, edits, declines, rings, count, advance: (ms: number) => (t += ms), now: () => t, last: () => last }
}

const callPost = (now: number, ring: string[], userId = 'alex') => ({
  id: 'p1',
  channelId: 'c1',
  userId,
  createAt: now,
  props: { [CALL_PROP]: { invite: 'inv', url: 'https://call/j/inv', ring } },
})

test('a fresh call for me rings; a call for someone else or my own does not', () => {
  const s = setup()
  assert.equal(s.ringer.onPost(callPost(s.now(), ['bob']), 'me', 'Alex', ''), false)
  assert.equal(s.ringer.onPost(callPost(s.now(), ['me'], 'me'), 'me', 'Me', ''), false)
  assert.equal(s.ringer.onPost({ ...callPost(s.now(), ['me']), props: {} }, 'me', 'Alex', ''), false)
  assert.equal(s.ringer.onPost(callPost(s.now(), ['me']), 'me', 'Alex', ''), true)
  assert.deepEqual(s.rings, ['Alex'])
  assert.equal(s.last().incoming?.url, 'https://call/j/inv')
})

test('an old call post (catch-up after a gap) does not ring', () => {
  const s = setup()
  assert.equal(s.ringer.onPost(callPost(s.now() - RING_MS - 1, ['me']), 'me', 'Alex', ''), false)
})

test('incoming stops after the ring time, when answered elsewhere, or when the caller edits the post', async () => {
  const s = setup(1)
  s.ringer.onPost(callPost(s.now(), ['me']), 'me', 'Alex', '')
  s.advance(RING_MS + 1)
  await s.ringer.tick()
  assert.equal(s.last().incoming, null)

  s.ringer.onPost(callPost(s.now(), ['me']), 'me', 'Alex', '')
  s.count.value = 2
  await s.ringer.tick()
  assert.equal(s.last().incoming, null)

  s.ringer.onPost(callPost(s.now(), ['me']), 'me', 'Alex', '')
  s.ringer.onPostEdited('p1')
  assert.equal(s.last().incoming, null)
})

test('declining reacts on the call post', async () => {
  const s = setup()
  s.ringer.onPost(callPost(s.now(), ['me']), 'me', 'Alex', '')
  await s.ringer.declineIncoming()
  assert.deepEqual(s.declines, ['p1'])
  assert.equal(s.last().incoming, null)
})

const outgoing = { postId: 'p1', channelId: 'c1', invite: 'inv', url: 'https://call/j/inv', ring: [{ userId: 'bob', name: 'Bob' }] }

test('outgoing: someone joins → joined, no post edit; the card goes away later', async () => {
  const s = setup(1)
  s.ringer.startOutgoing(outgoing)
  await s.ringer.tick()
  assert.equal(s.last().outgoing?.state, 'ringing')
  s.count.value = 2
  await s.ringer.tick()
  assert.equal(s.last().outgoing?.state, 'joined')
  assert.deepEqual(s.edits, [])
  s.advance(6_000)
  await s.ringer.tick()
  assert.equal(s.last().outgoing, null)
})

test('outgoing: no answer in time → missed, the post says so', async () => {
  const s = setup(1)
  s.ringer.startOutgoing(outgoing)
  s.advance(RING_MS + 1)
  await s.ringer.tick()
  assert.equal(s.last().outgoing?.state, 'missed')
  assert.match(s.edits[0], /Missed call/)
})

test('outgoing: everyone declines → declined; cancel → cancelled', () => {
  const s = setup()
  s.ringer.startOutgoing({ ...outgoing, ring: [{ userId: 'bob', name: 'Bob' }, { userId: 'eve', name: 'Eve' }] })
  s.ringer.onReaction('p1', 'bob', 'x')
  assert.equal(s.last().outgoing?.state, 'ringing')
  s.ringer.onReaction('p1', 'eve', 'thumbsup')
  s.ringer.onReaction('p1', 'eve', 'x')
  assert.equal(s.last().outgoing?.state, 'declined')
  assert.match(s.edits[0], /declined by Bob, Eve/)

  const c = setup()
  c.ringer.startOutgoing(outgoing)
  c.ringer.cancelOutgoing()
  assert.equal(c.last().outgoing?.state, 'cancelled')
  assert.match(c.edits[0], /cancelled/)
})
