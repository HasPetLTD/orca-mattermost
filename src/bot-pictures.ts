import { open, lstat, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { BotOptions } from './protocol'

type Bot = BotOptions['bots'][number]

// The CLI omits avatars. Orca ships the base mascot images as hashed WebP assets.
async function mascot(id: string, assets: string) {
  const key = (await readdir(assets)).find(k => k.startsWith(id + '-') && k.endsWith('.webp') && !k.includes('-rim-'))
  if (!key) return
  const bytes = await localFile(join(assets, key), 128000)
  if (bytes.toString('ascii', 8, 12) === 'WEBP') return 'data:image/webp;base64,' + bytes.toString('base64')
}

// Orca ships two resolutions. Only the small atlas carries placement in
// 128-unit mascot coordinates. Match the WebP by dimensions, not hash order.
async function outfitFor(id: string, outfit: string, assets: string): Promise<Bot['outfit']> {
  if (typeof outfit !== 'string' || !/^[a-z][a-z-]{0,35}$/.test(outfit)) return
  const files = (await readdir(assets)).filter(k => k.startsWith(outfit + '-'))
  const valid = (a: unknown, length: number): a is number[] =>
    Array.isArray(a) && a.length === length && a.every(n => Number.isFinite(n) && Math.abs(n) <= 4096)
  for (const file of files.filter(f => f.endsWith('.json'))) {
    const { sheet, layers } = JSON.parse((await localFile(join(assets, file), 128000)).toString())
    const { rect, at, faceRect } = layers?.[id] || {}
    if (!valid(at, 4) || !valid(rect, 4) || !valid(sheet, 2)) continue
    for (const image of files.filter(f => f.endsWith('.webp'))) {
      const bytes = await localFile(join(assets, image), 400000)
      if (bytes.toString('ascii', 8, 16) !== 'WEBPVP8X' ||
        bytes.readUIntLE(24, 3) + 1 !== sheet[0] || bytes.readUIntLE(27, 3) + 1 !== sheet[1]) continue
      return { image: 'data:image/webp;base64,' + bytes.toString('base64'), sheet, rect, at,
        ...(valid(faceRect, 4) ? { faceRect } : {}) }
    }
  }
}

async function localFile(path: string, limit: number) {
  const info = await lstat(path)
  if (!info.isFile() || info.size > limit) throw Error('Invalid bot file')
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(info.size)
    if ((await file.read(buffer, 0, info.size, 0)).bytesRead !== info.size) throw Error('Short read')
    return buffer
  } finally { await file.close() }
}

function assetDirectory() {
  const cli = process.env.ORCA_CLI_COMMAND
  const resources = cli ? join(dirname(cli), '..') :
    (process as typeof process & { resourcesPath?: string }).resourcesPath || '/Applications/Orca.app/Contents/Resources'
  return join(resources, 'app.asar.unpacked', 'out', 'renderer', 'assets')
}

export async function withPictures(bots: Bot[], root = join(homedir(), '.orca', 'bots'), assets = assetDirectory()) {
  // Leave room for route metadata under the panel response limit.
  let remaining = 720000
  for (const bot of bots) {
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(bot.name)) continue
    try {
      const dir = join(root, bot.name)
      if (!(await lstat(dir)).isDirectory()) continue
      const meta = JSON.parse((await localFile(join(dir, 'bot.json'), 128000)).toString())
      if (meta.id !== bot.id || meta.name !== bot.name || typeof meta.avatar !== 'string') continue
      const avatar = meta.avatar
      let picture: string | undefined
      if (/^mascot:[A-Z][0-9]+$/.test(avatar)) {
        picture = await mascot(avatar.slice(7), assets)
      } else if (avatar.startsWith('upload:')) {
        const png = await localFile(join(dir, 'avatar.png'), Math.floor(remaining * 0.74))
        if (png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') picture = 'data:image/png;base64,' + png.toString('base64')
      } else if (avatar.length <= 24 && /\p{Extended_Pictographic}/u.test(avatar)) picture = avatar
      if (picture && picture.length <= remaining) {
        bot.picture = picture
        remaining -= picture.length
        if (avatar.startsWith('mascot:') && meta.avatarOutfit) {
          const outfit = await outfitFor(avatar.slice(7), meta.avatarOutfit, assets).catch(() => undefined)
          if (outfit && outfit.image.length + 512 <= remaining) {
            bot.outfit = outfit
            remaining -= outfit.image.length + 512
          }
        }
        if (typeof meta.avatarColor === 'string' && /^#[a-f0-9]{6}$/i.test(meta.avatarColor)) bot.color = meta.avatarColor
      }
    } catch { /* Older installs and missing pictures use the panel's initials. */ }
  }
  return bots
}
