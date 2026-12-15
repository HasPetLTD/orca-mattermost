import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Inbox } from './inbox'
import type { MmChannel, MmPost } from './protocol'

const post = (over: Partial<MmPost>): MmPost => ({
  id: 'p1', channelId: 'c1', userId: 'u2', rootId: 'r1', message: 'hi',
  createAt: 1, updateAt: 1, editAt: 0, type: '', replyCount: 0, files: [], reactions: [],
  attachments: [], ownMessage: 'hi',
  ...over,
})
const channel = (type: MmChannel['type']) => ({ id: 'c1', type, displayName: 'C' }) as MmChannel

test('a thread reply in a DM gives a DM card and a thread card, in a channel a thread card', () => {
  const inbox = new Inbox()
  inbox.add('dm', post({}), channel('D'))
  inbox.add('thread', post({}), channel('D'))
  assert.deepEqual(inbox.list().map((i) => i.key).sort(), ['ch:c1', 'thread:r1'])
  // Reading the DM clears its DM card; the thread card waits until the thread is read.
  inbox.removeChannel('c1')
  assert.deepEqual(inbox.list().map((i) => i.key), ['thread:r1'])

  const other = new Inbox()
  other.add('thread', post({}), channel('O'))
  assert.deepEqual(other.list().map((i) => i.key), ['thread:r1'])
})
