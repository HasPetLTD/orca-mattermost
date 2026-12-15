import { execFile } from 'node:child_process'
import type { CreatedIssue } from './linear'

export type GithubRun = (args: string[], input: string) => Promise<string>

const runGh: GithubRun = (args, input) => new Promise((resolve, reject) => {
  const child = execFile('gh', args, { timeout: 30000 }, (err, stdout) => {
    if (!err) return resolve(stdout)
    reject(new Error(err.code === 'ENOENT'
      ? 'Install GitHub CLI (gh) to create GitHub issues.'
      : 'Check the repository, gh auth status and issue permissions. Check GitHub before retrying.'))
  })
  child.stdin?.on('error', reject)
  child.stdin?.end(input)
})

export async function createGithubIssue(
  input: { repo: string; title: string; description: string },
  run: GithubRun = runGh
): Promise<CreatedIssue> {
  const repo = input.repo.trim()
  if (!/^[a-z0-9][a-z0-9-]*\/[\w.-]+$/i.test(repo) || /^\.+$/.test(repo.split('/')[1])) {
    throw new Error('Enter a GitHub repository as owner/repo.')
  }
  const title = input.title.trim()
  if (!title) throw new Error('Enter an issue title.')
  const result = JSON.parse(await run(
    ['api', '--hostname', 'github.com', '--method', 'POST', `repos/${repo}/issues`, '--input', '-'],
    JSON.stringify({ title, body: input.description })
  ))
  if (!Number.isSafeInteger(result.number) || result.number < 1) {
    throw new Error('Missing issue number. Check GitHub before retrying.')
  }
  return {
    identifier: `${repo}#${result.number}`, title,
    url: `https://github.com/${repo}/issues/${result.number}`, assignee: '',
  }
}
