import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, normalize } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { GithubInfo } from './protocol'

type Run = (cmd: string, args: string[], cwd?: string) => Promise<string>

function defaultRun(cmd: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err)
      else resolve(String(stdout))
    })
  })
}

const GH_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues|commit)\/([\w]+)/
// PR state changes; keep answers for a few minutes only.
const GH_CACHE_MS = 5 * 60_000

export function createDevLinks(orca: OrcaWorkerApi, run: Run = defaultRun) {
  const ghCache = new Map<string, { at: number; info: GithubInfo | null }>()

  async function focusedWorktree() {
    const ctx = await orca.host.call('workspace.readContext', {})
    if (!ctx?.workspaceId) return null
    const list = await orca.host.call('workspace.list', {})
    const row = list.workspaces.find((w) => w.id === ctx.workspaceId)
    if (!row || (row.hostId && row.hostId !== 'local')) return null
    return row
  }

  /** Finds the file in the focused worktree (exact path, else a unique path suffix) and opens it. */
  async function openFile(path: string): Promise<{ opened: boolean; path?: string; reason?: string }> {
    const row = await focusedWorktree()
    if (!row) return { opened: false, reason: 'No local worktree is selected in Orca' }
    const clean = normalize(path.replace(/^\.?\//, '').replace(/^[ab]\//, ''))
    if (clean.startsWith('..')) return { opened: false, reason: 'The path is outside the worktree' }
    let rel: string | null = existsSync(join(row.path, clean)) ? clean : null
    if (!rel) {
      const files = (await run('git', ['ls-files'], row.path).catch(() => '')).split('\n')
      const matches = files.filter((f) => f === clean || f.endsWith(`/${clean}`))
      if (matches.length === 1) rel = matches[0]
      else if (matches.length > 1) return { opened: false, reason: `Several files match: ${matches.slice(0, 3).join(', ')}` }
    }
    if (!rel) return { opened: false, reason: `${clean} not found in ${row.name}` }
    await orca.host.call('editor.open', { workspaceId: row.id, path: rel })
    return { opened: true, path: rel }
  }

  async function githubInfo(url: string): Promise<GithubInfo | null> {
    const m = GH_URL.exec(url)
    if (!m) return null
    const [, owner, repo, kind, id] = m
    const cached = ghCache.get(url)
    if (cached && Date.now() - cached.at < GH_CACHE_MS) return cached.info
    let info: GithubInfo | null = null
    try {
      if (kind === 'commit') {
        const out = JSON.parse(
          await run('gh', ['api', `repos/${owner}/${repo}/commits/${id}`, '--jq', '{message: .commit.message, sha: .sha}'])
        )
        info = { kind: 'commit', title: String(out.message).split('\n')[0], state: 'commit', ref: String(out.sha).slice(0, 7), repo }
      } else {
        const path = kind === 'pull' ? `repos/${owner}/${repo}/pulls/${id}` : `repos/${owner}/${repo}/issues/${id}`
        const out = JSON.parse(
          await run('gh', ['api', path, '--jq', '{title, state, merged: (.merged // false), draft: (.draft // false)}'])
        )
        const state = out.merged ? 'merged' : out.draft ? 'draft' : String(out.state)
        info = { kind: kind === 'pull' ? 'pr' : 'issue', title: String(out.title), state, ref: `#${id}`, repo }
      }
    } catch {
      info = null
    }
    ghCache.set(url, { at: Date.now(), info })
    return info
  }

  function register(): void {
    orca.panels.handle('mm.openFile', async ({ path }) => openFile(path))
    orca.panels.handle('mm.githubInfo', async ({ urls }) => {
      const out: Record<string, GithubInfo> = {}
      for (const url of urls.slice(0, 20)) {
        const info = await githubInfo(url)
        if (info) out[url] = info
      }
      return { info: out }
    })
  }

  return { register, openFile, githubInfo }
}
