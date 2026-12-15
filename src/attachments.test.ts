import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAttachmentOpener, safeFileName } from './attachments'

test('safeFileName keeps the extension and drops path parts', () => {
  assert.equal(safeFileName('../../etc/report v2.pdf'), 'report v2.pdf')
  assert.equal(safeFileName('a/b:c?.html'), 'b_c_.html')
  assert.equal(safeFileName('отчёт.pdf'), 'отчёт.pdf')
})

test('opens a PDF in an Orca tab and an HTML file externally, downloading each once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mm-att-'))
  let downloads = 0
  const orcaCalls: string[][] = []
  const external: string[] = []
  const opener = createAttachmentOpener({
    dir,
    fetchFile: async () => {
      downloads++
      return Buffer.from('%PDF-1.4')
    },
    runOrca: async (args) => {
      orcaCalls.push(args)
      return {}
    },
    openExternal: async (path) => {
      external.push(path)
    },
  })
  await opener.open('f1', 'spec.pdf', 'orca')
  await opener.open('f1', 'spec.pdf', 'external')
  assert.equal(downloads, 1)
  assert.deepEqual(orcaCalls[0].slice(0, 3), ['tab', 'create', '--url'])
  assert.ok(orcaCalls[0][3].startsWith('file://') && orcaCalls[0][3].endsWith('/f1/spec.pdf'))
  assert.ok(external[0].endsWith(join('f1', 'spec.pdf')))
  assert.equal(readFileSync(external[0], 'utf8'), '%PDF-1.4')
})

test('identical attachment IDs on different accounts use separate copies', async () => {
  let owner = 'alice'
  const opener = createAttachmentOpener({
    dir: mkdtempSync(join(tmpdir(), 'mm-att-')),
    account: () => owner,
    fetchFile: async () => Buffer.from(owner),
  })
  const first = await opener.localCopy('f1', 'spec.pdf')
  owner = 'bob'
  const second = await opener.localCopy('f1', 'spec.pdf')
  assert.notEqual(first, second)
  assert.equal(readFileSync(first, 'utf8'), 'alice')
  assert.equal(readFileSync(second, 'utf8'), 'bob')
})
