import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLinear, parseDrafts } from './linear'

test('parseDrafts reads JSON around prose and cleans fields', () => {
  const drafts = parseDrafts(
    'Here: {"issues":[{"title":" Ship icons ","description":"d","assignee":"Ivan S","priority":"high","dueDate":"2026-12-01"},' +
      '{"title":"x","priority":"asap","dueDate":"Friday"},{"title":""}]}'
  )
  assert.deepEqual(drafts, [
    { title: 'Ship icons', description: 'd', assignee: 'Ivan S', priority: 'high', dueDate: '2026-12-01' },
    { title: 'x', description: '', assignee: '', priority: 'none', dueDate: '' },
  ])
})

test('create passes team, title, assignee and priority; the body goes to stdin', async () => {
  const calls: { args: string[]; stdin?: string }[] = []
  const linear = createLinear(async (args, stdin) => {
    calls.push({ args, stdin })
    return { issue: { identifier: 'PET-9', title: 'Ship icons', url: 'https://linear.app/x/PET-9', assignee: { displayName: 'ivan' } } }
  })
  const out = await linear.create('PET', { title: 'Ship icons', description: 'body', assigneeId: 'u-ivan', priority: 'none', dueDate: 'bad' })
  assert.deepEqual(out, { identifier: 'PET-9', title: 'Ship icons', url: 'https://linear.app/x/PET-9', assignee: 'ivan' })
  assert.deepEqual(calls[0].args, ['linear', 'save-issue', '--team', 'PET', '--title', 'Ship icons', '--body-file', '-', '--assignee', 'u-ivan'])
  assert.equal(calls[0].stdin, 'body')
})
