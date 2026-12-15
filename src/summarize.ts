import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import type { MmPost } from './protocol'

// Enough context for a useful summary; older messages add little and slow the model down.
const MAX_POSTS = 250
const MAX_POST_CHARS = 1500
const TIMEOUT_MS = 90_000

const SYSTEM_PROMPT = [
  'You help a developer catch up on a work chat quickly.',
  'Write in English, briefly, in Markdown, with no introduction or conclusion.',
  'Structure: "**Highlights**" — decisions and news (up to 5 items);',
  '"**Waiting on you**" — questions and requests to the user (only if any);',
  '"**Open**" — unresolved questions (only if any).',
  'Name the authors. Do not invent anything: use only what is in the messages.',
].join(' ')

export function findClaude(): string | null {
  const candidates = [
    ...(process.env.PATH ?? '').split(':').map((dir) => join(dir, 'claude')),
    join(homedir(), '.local/bin/claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ]
  return candidates.find((p) => p && existsSync(p)) ?? null
}

export function buildTranscript(
  posts: MmPost[],
  nameOf: (userId: string) => string
): string {
  return posts
    .filter((p) => p.message.trim() && !p.type.startsWith('system_'))
    .slice(-MAX_POSTS)
    .map((p) => {
      const time = new Date(p.createAt).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
      const reply = p.rootId ? ' [in thread]' : ''
      return `${nameOf(p.userId)} (${time})${reply}: ${p.message.slice(0, MAX_POST_CHARS)}`
    })
    .join('\n')
}

/** Runs the local `claude` CLI with no tools, hooks or user settings; resolves with its answer. */
export function runClaude(prompt: string, system = SYSTEM_PROMPT, claudePath = findClaude()): Promise<string> {
  if (!claudePath) return Promise.reject(new Error('claude CLI not found'))
  return new Promise((resolve, reject) => {
    const child = spawn(
      claudePath,
      [
        '-p',
        '--model', 'haiku',
        '--tools', '',
        '--no-session-persistence',
        '--strict-mcp-config',
        '--setting-sources', '',
        '--system-prompt', system,
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        // Orca starts workers with a minimal environment; claude finds its login by user name.
        env: { ...process.env, USER: userInfo().username, LOGNAME: userInfo().username },
      }
    )
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new Error('claude did not finish in 90 s'))
    }, TIMEOUT_MS)
    child.stdout.on('data', (d) => (out += String(d)))
    child.stderr.on('data', (d) => (err += String(d)))
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0 && out.trim()) resolve(out.trim())
      else reject(new Error((err.trim() || out.trim()).split('\n').slice(-2).join(' ').slice(0, 300) || `claude exited with code ${code}`))
    })
    child.stdin.end(prompt)
  })
}
