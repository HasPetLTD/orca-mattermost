import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'

// Linear goes through Orca's own connection (`orca linear …`): no API key in the plugin.

export interface LinearTeam {
  id: string
  key: string
  name: string
}

export interface LinearMember {
  id: string
  name: string
}

export type LinearPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent'

export interface IssueDraft {
  title: string
  description: string
  /** Chat name of the person who should do it; '' when unclear. */
  assignee: string
  priority: LinearPriority
  /** YYYY-MM-DD or ''. */
  dueDate: string
}

export interface IssueInput {
  title: string
  description: string
  assigneeId?: string
  priority: LinearPriority
  dueDate?: string
}

export interface CreatedIssue {
  identifier: string
  title: string
  url: string
  assignee: string
}

export interface LinearIssueInfo {
  identifier: string
  title: string
  url: string
  state: string
  /** Linear's state type: backlog, unstarted, started, completed, canceled, triage. */
  stateType: string
  color: string
  assignee: string
}

export type LinearRun = (args: string[], stdin?: string) => Promise<Record<string, unknown>>

const PRIORITIES: LinearPriority[] = ['none', 'low', 'medium', 'high', 'urgent']
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function findOrcaCli(): string | null {
  const candidates = [
    ...(process.env.PATH ?? '').split(':').map((dir) => join(dir, 'orca')),
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    join(homedir(), 'Applications/Orca.app/Contents/Resources/bin/orca'),
  ]
  return candidates.find((p) => p && existsSync(p)) ?? null
}

/** Runs `orca <args> --json`; resolves with `result`, rejects with Orca's error message. */
export function defaultLinearRun(args: string[], stdin?: string): Promise<Record<string, unknown>> {
  const cli = findOrcaCli()
  if (!cli) return Promise.reject(new Error('Orca CLI not found'))
  return new Promise((resolve, reject) => {
    const child = execFile(
      cli,
      [...args, '--json'],
      {
        timeout: 30_000,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, USER: userInfo().username, LOGNAME: userInfo().username, HOME: homedir() },
      },
      (err, stdout) => {
        let parsed: { ok?: boolean; result?: Record<string, unknown>; error?: { message?: string } } | null = null
        try {
          parsed = JSON.parse(String(stdout))
        } catch {
          parsed = null
        }
        if (parsed?.ok) resolve(parsed.result ?? {})
        else reject(new Error(parsed?.error?.message || (err ? err.message : 'Linear request failed')))
      }
    )
    if (stdin !== undefined) child.stdin?.end(stdin)
  })
}

export function createLinear(run: LinearRun = defaultLinearRun) {
  async function teams(): Promise<LinearTeam[]> {
    const res = await run(['linear', 'team', 'list'])
    const list = (res.teams ?? []) as { id: string; key: string; name: string }[]
    return list.map((t) => ({ id: t.id, key: t.key, name: t.name }))
  }

  async function members(team: string): Promise<LinearMember[]> {
    const res = await run(['linear', 'team', 'members', '--team', team])
    const list = (res.members ?? []) as { id: string; displayName?: string; name?: string }[]
    return list.map((m) => ({ id: m.id, name: m.displayName || m.name || m.id }))
  }

  async function create(team: string, issue: IssueInput): Promise<CreatedIssue> {
    const args = ['linear', 'save-issue', '--team', team, '--title', issue.title.slice(0, 250), '--body-file', '-']
    if (issue.assigneeId) args.push('--assignee', issue.assigneeId)
    if (issue.priority !== 'none') args.push('--priority', issue.priority)
    if (issue.dueDate && DATE_RE.test(issue.dueDate)) args.push('--due-date', issue.dueDate)
    const res = await run(args, issue.description)
    const out = (res.issue ?? res) as { identifier?: string; title?: string; url?: string; assignee?: { displayName?: string } | null }
    if (!out.identifier) throw new Error('Linear did not return the new issue')
    return {
      identifier: out.identifier,
      title: out.title ?? issue.title,
      url: out.url ?? '',
      assignee: out.assignee?.displayName ?? '',
    }
  }

  async function issue(id: string): Promise<LinearIssueInfo> {
    const res = await run(['linear', 'issue', id])
    const i = (res.issue ?? {}) as {
      identifier?: string
      title?: string
      url?: string
      state?: { name?: string; type?: string; color?: string }
      assignee?: { displayName?: string } | null
    }
    if (!i.identifier) throw new Error(`${id} not found`)
    return {
      identifier: i.identifier,
      title: i.title ?? '',
      url: i.url ?? '',
      state: i.state?.name ?? '',
      stateType: i.state?.type ?? '',
      color: /^#[0-9a-f]{3,8}$/i.test(i.state?.color ?? '') ? String(i.state?.color) : '',
      assignee: i.assignee?.displayName ?? '',
    }
  }

  return { teams, members, create, issue }
}

export const DRAFT_SYSTEM_PROMPT = [
  'You turn a work chat discussion into issues for GitHub or Linear.',
  'Reply with JSON only, no prose: {"issues":[{"title":"","description":"","assignee":"","priority":"none","dueDate":""}]}.',
  'Make an issue only for real work that someone agreed to do or was asked to do; skip chit-chat and done work.',
  'Return 0 to 8 issues. Merge duplicates.',
  'title: imperative, at most 80 characters, in the language of the discussion.',
  'description: Markdown, 2 to 6 lines: what to do and why, key details and decisions; quote short phrases.',
  'assignee: the chat name of the person who should do it, exactly as written in the chat, or "" when unclear.',
  'priority: none, low, medium, high or urgent; use none unless the chat states urgency.',
  'dueDate: YYYY-MM-DD only when the chat states a date or a day; else "".',
].join(' ')

/** Reads the model's answer; tolerates text around the JSON object. */
export function parseDrafts(text: string): IssueDraft[] {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('The model did not return issues')
  const data = JSON.parse(text.slice(start, end + 1)) as { issues?: Partial<IssueDraft>[] }
  return (data.issues ?? [])
    .filter((i) => typeof i.title === 'string' && i.title.trim())
    .slice(0, 8)
    .map((i) => ({
      title: String(i.title).trim().slice(0, 250),
      description: String(i.description ?? '').trim(),
      assignee: String(i.assignee ?? '').trim(),
      priority: PRIORITIES.includes(i.priority as LinearPriority) ? (i.priority as LinearPriority) : 'none',
      dueDate: DATE_RE.test(String(i.dueDate ?? '')) ? String(i.dueDate) : '',
    }))
}
