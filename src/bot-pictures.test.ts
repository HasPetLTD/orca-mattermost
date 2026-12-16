import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withPictures } from './bot-pictures'

test('local bot pictures require a matching id and stay within the panel limit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bot-pictures-'))
  const bot = { id: 'one', name: 'helper', paused: false }
  const dir = join(root, bot.name)
  const save = (avatar: string) => writeFile(join(dir, 'bot.json'), JSON.stringify({ ...bot, avatar, avatarColor: '#122334' }))
  const picture = async (id = bot.id) => (await withPictures([{ ...bot, id }], root, root))[0].picture
  try {
    await mkdir(dir)
    await save('mascot:A1')
    await writeFile(join(root, 'A1-test.webp'), 'RIFF0000WEBP')
    assert.match(await picture() || '', /^data:image\/webp;base64,/)
    assert.equal(await picture('other'), undefined)
    await save('🤖')
    assert.equal(await picture(), '🤖')
    await save('upload:1')
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    await writeFile(join(dir, 'avatar.png'), png)
    assert.equal(await picture(), 'data:image/png;base64,' + png.toString('base64'))
    await writeFile(join(dir, 'avatar.png'), Buffer.concat([png, Buffer.alloc(600000)]))
    assert.equal(await picture(), undefined)
  } finally { await rm(root, { recursive: true, force: true }) }
})
