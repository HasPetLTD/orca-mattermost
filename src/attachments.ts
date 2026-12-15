import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defaultLinearRun, type LinearRun } from './linear'

// The panel may not frame documents (frame-src 'none'), so PDF and HTML open outside it:
// in a tab of Orca's own browser, or in the system's default app.

export type OpenTarget = 'orca' | 'external'

export type OpenDeps = {
  /** Downloads the file's bytes from Mattermost. */
  fetchFile: (fileId: string) => Promise<Buffer>
  runOrca?: LinearRun
  openExternal?: (path: string) => Promise<void>
  dir?: string
  account?: () => string
}

function defaultOpenExternal(path: string): Promise<void> {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [path]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', path]]
        : ['xdg-open', [path]]
  return new Promise((resolve, reject) => {
    execFile(cmd, args as string[], { timeout: 15_000 }, (err) => (err ? reject(err) : resolve()))
  })
}

/** A file name that is safe on disk and keeps its extension, so the right app opens it. */
export function safeFileName(name: string): string {
  const clean = basename(name).replace(/[^\w.\- ()Ѐ-ӿ]/g, '_').replace(/^\.+/, '')
  return clean.slice(-120) || 'file'
}

export function createAttachmentOpener(deps: OpenDeps) {
  const runOrca = deps.runOrca ?? defaultLinearRun
  const openExternal = deps.openExternal ?? defaultOpenExternal
  const root = deps.dir ?? join(tmpdir(), 'orca-mattermost-files')

  async function localCopy(fileId: string, name: string): Promise<string> {
    const owner = deps.account?.() ?? ''
    if (!/^[a-zA-Z0-9_-]+$/.test(fileId) || (deps.account && !/^\w+$/.test(owner))) {
      throw new Error('Invalid attachment or account')
    }
    const dir = join(root, owner, fileId)
    const path = join(dir, safeFileName(name))
    // Files on the server do not change; one download per file is enough.
    if (!existsSync(path)) {
      await mkdir(dir, { recursive: true })
      await writeFile(path, await deps.fetchFile(fileId))
    }
    return path
  }

  async function open(fileId: string, name: string, target: OpenTarget): Promise<{ opened: true }> {
    const owner = deps.account?.()
    const path = await localCopy(fileId, name)
    if (owner !== deps.account?.()) throw new Error('Account changed')
    if (target === 'orca') {
      await runOrca(['tab', 'create', '--url', pathToFileURL(path).href, '--focus'])
    } else {
      await openExternal(path)
    }
    return { opened: true }
  }

  return { open, localCopy }
}
