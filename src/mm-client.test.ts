import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapPost } from './mm-client'

test('mapPost shows the text of message attachments from bots', () => {
  const post = mapPost({
    id: 'p1',
    channel_id: 'c1',
    user_id: 'bot',
    message: '',
    props: {
      attachments: [
        {
          title: 'CPU high',
          title_link: 'https://grafana.example/d/1',
          text: 'api-1 at 97%',
          fields: [{ title: 'Severity', value: 'critical' }],
        },
        { fallback: 'Resolved: disk' },
      ],
    },
  })
  assert.equal(
    post.message,
    '**[CPU high](https://grafana.example/d/1)**\napi-1 at 97%\n**Severity:** critical\n\nResolved: disk'
  )
  assert.equal(post.ownMessage, '')
  assert.equal(post.attachments.length, 2)
  assert.equal(post.attachments[0].titleLink, 'https://grafana.example/d/1')
  assert.deepEqual(post.attachments[0].fields, [{ title: 'Severity', value: 'critical', short: false }])
  assert.equal(post.attachments[1].text, 'Resolved: disk')
})

test('only explicit Orca reply metadata sets the bot reply marker', () => {
  const raw = { id: 'p', user_id: 'me', channel_id: 'c', message: '**demo · Orca**\n\nAnswer' }
  assert.equal(mapPost(raw).orcaBotReply, undefined)
  assert.equal(mapPost({ ...raw, props: { orca_bot_reply: true } }).orcaBotReply, true)
  assert.equal(mapPost({ ...raw, props: { orca_bot_reply: 'false' } }).orcaBotReply, undefined)
})
