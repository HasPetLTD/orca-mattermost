import type { OrcaWorkerApi } from 'orca/worker'
import { defaultLinearRun, type LinearRun } from './linear'
import type { BotOptions, BotRoute, MmPost } from './protocol'

type Bot = BotOptions['bots'][number]
type Snapshot = { format: string; content: string; truncated: boolean }
type Run = { id: string; automationId: string; status: string; outputSnapshot?: Snapshot | null }
type Ask = { postId: string; channelId: string; rootId: string; bot: BotRoute; question: string }

export async function localBots(cli: LinearRun): Promise<Bot[]> {
  const { bots } = await cli(['bot', 'list'])
  if (!Array.isArray(bots)) throw new Error('Bot listing unavailable')
  return bots.filter(b => typeof b?.id === 'string' && typeof b.name === 'string' &&
    /^[a-z0-9][a-z0-9_-]*$/i.test(b.name) && !b.server)
    .map(({ id, name, paused }) => ({ id, name, paused: !!paused }))
}

function parseAsk(post: MmPost, routes: BotRoute[]): Ask | null {
  if (!post.id || !post.channelId || post.type || post.editAt) return null
  const match = /^@([a-z0-9_-]+)(?:[:,])?\s+([\s\S]+)$/i.exec(post.ownMessage.trim())
  if (!match || !match[2].trim()) return null
  const bot = routes.find(b => b.name.toLowerCase() === match[1].toLowerCase() &&
    (!b.channelId || b.channelId === post.channelId))
  return bot ? { postId: post.id, channelId: post.channelId, rootId: post.rootId || post.id, bot, question: match[2].trim() } : null
}

function answerText(run: Run) {
  const output = run.outputSnapshot
  if (run.status !== 'completed' || output?.format !== 'plain_text' || !output.content?.trim()) {
    return 'No answer was available. Check the bot in Orca before retrying.'
  }
  // Avoid pinging channel members or triggering another bot through generated text.
  const text = output.content.trim().replace(/@/g, '@\u200b')
  return text.length > 15000 || output.truncated ? text.slice(0, 15000) + '\n\n[Truncated in Mattermost]' : text
}

// A plugin has no agent mailbox. A disabled bot automation gives us one manual
// run with its own chat and a final answer tied to that exact run ID.
async function askBot(cli: LinearRun, ask: Ask, allowed: () => boolean): Promise<string | null> {
  const { bot, question, postId } = ask
  const available = (await localBots(cli)).some(b => !b.paused && b.id === bot.id && b.name === bot.name)
  if (!allowed()) return null
  if (!available) return 'This bot is paused or unavailable in Orca.'
  const prompt = [
    'Answer the following request from the owner in their language. Your final answer will be posted to a shared Mattermost thread.',
    'Do not send a separate message. Keep credentials, personal information and private context out of your answer.',
    '', question,
  ].join('\n')
  const { automation } = await cli(['automations', 'create', '--bot', bot.id,
    '--name', `Mattermost · ${bot.name} · ${postId}`, '--disabled', '--trigger', '0 0 1 1 *',
    '--runs-in', 'new', '--results-to', 'none', '--prompt', prompt]) as {
      automation: { id: string; enabled: boolean; bot: { botId: string; runsIn: string; resultsTo: string } }
    }
  if (!automation?.id) throw new Error('Missing automation ID')
  const id = automation.id
  try {
    if (!allowed()) return null
    if (automation.enabled !== false || automation.bot?.botId !== bot.id ||
      automation.bot.runsIn !== 'new' || automation.bot.resultsTo !== 'none') throw new Error('Unexpected bot target')
    const started = await cli(['automations', 'run', '--id', id])
    let run = started.run as Run | undefined
    const runId = run?.id
    const deadline = Date.now() + 15 * 60_000
    while (allowed()) {
      if (!runId || run?.id !== runId || run.automationId !== id) throw new Error('Unmatched bot result')
      if (!['pending', 'dispatching', 'dispatched'].includes(run.status)) return answerText(run)
      if (Date.now() >= deadline) return 'Timed out waiting for an answer. Check the bot in Orca before retrying.'
      await new Promise(resolve => setTimeout(resolve, 4000))
      if (!allowed()) return null
      const result = await cli(['automations', 'runs', '--id', id, '--limit', '5'])
      run = (result.runs as Run[]).find(r => r.id === runId)
    }
    return null
  } finally {
    await cli(['automations', 'remove', '--id', id]).catch(() => undefined)
  }
}

export function createBotMentions(orca: OrcaWorkerApi, deps: {
  cli?: LinearRun
  signedIn: () => boolean
  reply: (channelId: string, rootId: string, text: string) => Promise<unknown>
}) {
  const cli = deps.cli ?? defaultLinearRun
  let account = ''
  let routes: BotRoute[] = []
  let seen: string[] = []
  let queue = Promise.resolve()
  let generation = 0

  async function selectAccount(key: string) {
    const current = ++generation
    account = ''
    routes = []
    seen = []
    queue = Promise.resolve()
    if (!key) return
    const [saved, ids] = await Promise.all(['botRoutes', 'botSeen'].map(k => orca.storage.get(key + k).catch(() => null)))
    if (generation !== current) return
    account = key
    if (Array.isArray(saved)) routes = (saved as BotRoute[]).filter(r =>
      r && typeof r.id === 'string' && typeof r.name === 'string' && typeof r.channelId === 'string')
    if (Array.isArray(ids)) seen = ids as string[]
  }

  orca.panels.handle('mm.botOptions', async () => {
    const owner = generation
    if (!account || !deps.signedIn()) throw new Error('Sign in first')
    const bots = await localBots(cli).catch(() => { throw new Error('Could not list local bots. Check orca bot list.') })
    if (owner !== generation) throw new Error('Account changed')
    return { bots, routes }
  })

  orca.panels.handle('mm.setBotRoutes', async ({ routes: input }) => {
    const owner = generation
    if (!account || !deps.signedIn()) throw new Error('Sign in first')
    const bots = input.length ? await localBots(cli).catch(() => {
      throw new Error('Could not list local bots')
    }) : []
    const next = input.map(({ id, name, channelId }) => {
      if (!bots.some(b => b.id === id && b.name === name) || typeof channelId !== 'string') {
        throw new Error('Bot unavailable. Refresh the list.')
      }
      return routes.find(r => r.id === id && r.name === name && r.channelId === channelId) ?? { id, name, channelId }
    })
    if (owner !== generation) throw new Error('Account changed')
    await orca.storage.set(account + 'botRoutes', next)
    if (owner !== generation) throw new Error('Account changed')
    routes = next
    return { routes }
  })

  function posted(post: MmPost) {
    if (!account || !routes.length || seen.includes(post.id)) return
    const ask = parseAsk(post, routes)
    if (!ask) return
    const owner = generation
    const allowed = () => owner === generation && deps.signedIn() && routes.includes(ask.bot)
    seen = [...seen.slice(-255), post.id]
    const ids = seen
    // Serialize claims before starting a bot, but let separate questions finish independently.
    const claim = queue.then(async () => {
      if (!allowed()) return false
      await orca.storage.set(account + 'botSeen', ids)
      return allowed()
    })
    queue = claim.then(() => undefined, () => undefined)
    void claim.then(async accepted => {
      if (!accepted) return
      const text = await askBot(cli, ask, allowed).catch(() =>
        'Could not confirm an answer. Check the bot in Orca before retrying.')
      if (text && allowed()) await deps.reply(ask.channelId, ask.rootId, `**${ask.bot.name} · Orca**\n\n${text}`)
    }).catch(() => orca.log('Bot request could not be saved or delivered'))
  }

  return { selectAccount, posted }
}
