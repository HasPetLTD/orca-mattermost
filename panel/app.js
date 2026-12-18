const appEl = document.getElementById('app')

const initialState = {
  call: { incoming: null, outgoing: null },
  startingCall: false,
  conn: {
    status: 'logged_out',
    serverUrl: '',
    notifyMode: 'server',
    me: null,
    error: null,
    unreadMentions: 0,
    unreadMessages: 0,
    focus: { active: false, manual: false, auto: false, agentsBusy: false, held: 0 },
  },
  teams: [],
  selectedTeamId: null,
  channels: [],
  categories: [],
  collapsedCats: {},
  users: {},
  activeChannelId: null,
  activeThreadRootId: null,
  feed: { order: [], posts: {}, prevPostId: '', loading: false, newSince: 0 },
  thread: { order: [], posts: {}, loading: false },
  drafts: {},
  editingPostId: null,
  editDraft: '',
  reactPickerPostId: null,
  loginError: '',
  loginLoading: false,
  mfaRequired: false,
  loginForm: { serverUrl: '', loginId: '', password: '', mfaToken: '' },
  showSettings: false,
  setup: null,
  botSettings: null,
  botRoster: [],
  notifyTest: null,
  notifyLog: [],
  showNewDm: false,
  dmUsers: [],
  dmQuery: '',
  typingByChannel: {},
  mediaCache: {},
  avatarCache: {},
  downloads: {},
  attachments: {},
  statuses: {},
  ac: null,
  orca: { workspace: null, bindings: {}, agentReports: 'off' },
  ctxMenu: null,
  task: null,
  inbox: [],
  // Home screen tab: 'threads' or 'channels'.
  homeTab: 'channels',
  // Threads I follow, for the Threads tab.
  threads: { list: [], unfollowed: [], loaded: false, loading: false },
  // Threads tab: 'all' or 'unread', and an optional channel.
  threadsView: { filter: 'all', channelId: '' },
  // Threads pinned to the top of the Threads tab, newest pin first (kept in this plugin only):
  // { rootId, channelId, message, userId, at }.
  pinnedThreads: [],
  inboxReply: null,
  snoozeMenu: null,
  // Linear issues modal: source, drafts, team, result.
  linear: null,
  // Image and video viewer: { files, index, zoom }; previews and video blob URLs by file id.
  viewer: null,
  preview: null,
  videoCache: {},
  // File id being opened in Orca's browser or the default app.
  opening: null,
  // { channelId, leaveArmed }: the actions menu under one channel row.
  channelMenu: null,
  // A message whose delete button waits for the second click.
  deleteArmedPostId: null,
  switcher: null,
  ghInfo: {},
  // Linear issue id -> info, 'loading' or 'none'.
  linearInfo: {},
  summary: null,
}

let state = structuredClone(initialState)

const QUICK_REACTIONS = ['+1', 'white_check_mark', 'joy', 'heart', 'eyes', 'tada']

const EMOJI = {
  '+1': '👍', thumbsup: '👍', '-1': '👎', thumbsdown: '👎', heart: '❤️', joy: '😂',
  smile: '😄', smiley: '😃', grinning: '😀', laughing: '😆', slightly_smiling_face: '🙂',
  wink: '😉', blush: '😊', thinking_face: '🤔', thinking: '🤔', eyes: '👀', tada: '🎉',
  red_circle: '🔴', large_green_circle: '🟢', green_circle: '🟢', yellow_circle: '🟡', orange_circle: '🟠',
  large_blue_circle: '🔵', white_circle: '⚪', rotating_light: '🚨', no_entry: '⛔',
  fire: '🔥', rocket: '🚀', white_check_mark: '✅', heavy_check_mark: '✔️', x: '❌',
  warning: '⚠️', pray: '🙏', clap: '👏', raised_hands: '🙌', ok_hand: '👌', muscle: '💪',
  wave: '👋', 100: '💯', sob: '😭', cry: '😢', sweat_smile: '😅', rofl: '🤣',
  rolling_on_the_floor_laughing: '🤣', heart_eyes: '😍', sunglasses: '😎', star: '⭐',
  sparkles: '✨', point_up: '☝️', point_right: '👉', handshake: '🤝', partying_face: '🥳',
  facepalm: '🤦', man_facepalming: '🤦‍♂️', shrug: '🤷', see_no_evil: '🙈',
  upside_down_face: '🙃', neutral_face: '😐', confused: '😕', disappointed: '😞',
  angry: '😠', rage: '😡', bulb: '💡', memo: '📝', bug: '🐛', zap: '⚡', coffee: '☕',
  beer: '🍺', ok: '🆗', question: '❓', exclamation: '❗', hourglass: '⌛', lock: '🔒',
}

const CATEGORY_TITLES = {
  favorites: 'Favorites',
  channels: 'Channels',
  direct_messages: 'Direct messages',
}

// Orca checks request input as JSON and refuses a field set to `undefined` ("Invalid input").
// Every panel request goes through here so optional fields can stay `undefined` in code.
function request(name, input, options) {
  const clean = input === undefined ? undefined : JSON.parse(JSON.stringify(input))
  const view = state
  return orca.plugin.request(name, clean, options).then(result => {
    if (view !== state && name !== 'mm.logout') throw new Error('Account changed')
    return result
  })
}

let lastTypingSentAt = 0
let lastViewKey = null
let pendingScroll = null
let renderQueued = false
let pendingFocus = null
let pendingCaret = null
let acSeq = 0
let draftsTimer = null
// Orca drops a panel-to-worker request at 64 KiB (measured); 40 KiB raw is ~55 KiB of base64.
const UPLOAD_CHUNK_BYTES = 40 * 1024

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function emojiFor(name) {
  return EMOJI[name] ?? null
}


// Icons: paths from Lucide (https://lucide.dev, ISC license), drawn with currentColor.
const ICON_PATHS = {
  branch: '<path d="M6 3v12M18 9a9 9 0 0 1-9 9"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  sparkles: '<path d="M9.94 15.5A2 2 0 0 0 8.5 14.06l-6.14-1.58a.5.5 0 0 1 0-.96L8.5 9.94A2 2 0 0 0 9.94 8.5l1.58-6.14a.5.5 0 0 1 .96 0L14.06 8.5a2 2 0 0 0 1.44 1.44l6.14 1.58a.5.5 0 0 1 0 .96l-6.14 1.58a2 2 0 0 0-1.44 1.44l-1.58 6.14a.5.5 0 0 1-.96 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/>',
  phoneOff: '<path d="M10.1 13.9a14 14 0 0 0 3.732 2.668 1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2 18 18 0 0 1-12.728-5.272"/><path d="M22 2 2 22"/><path d="M4.76 13.582A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 .244.473"/>',
  phone: '<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  smilePlus: '<path d="M22 11v1a10 10 0 1 1-9-10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01"/><path d="M15 9h.01"/><path d="M16 5h6"/><path d="M19 2v6"/>',
  reply: '<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  listTodo: '<rect x="3" y="5" width="6" height="6" rx="1"/><path d="m3 17 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  pencil: '<path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  paperclip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  alarm: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M5 3 2 6"/><path d="m22 6-3-3"/><path d="M6.38 18.7 4 21"/><path d="M17.64 18.67 20 21"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  checkCheck: '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  bell: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  bellOff: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742"/><path d="m2 2 20 20"/><path d="M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05"/>',
  arrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  messagePlus: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6"/><path d="M9 10h6"/>',
  open: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  appWindow: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  fileText: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  pr: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M6 9v12"/>',
  issue: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1"/>',
  commit: '<circle cx="12" cy="12" r="3"/><path d="M3 12h6"/><path d="M15 12h6"/>',
}

function icon(name, cls = '') {
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[name] ?? ''}</svg>`
}

const FILE_PATH_RE =
  /(?:[\w.-]+\/)*[\w.-]+\.(?:tsx?|jsx?|mjs|cjs|py|go|rs|md|json|ya?ml|css|scss|html|sh|swift|kt|java|rb|sql|toml|tf|vue|svelte)(?::\d+(?::\d+)?)?/g
const GH_LINK_RE = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues|commit)\/(\w+)/
const pendingGithub = new Set()
// Call links from the calls gateway (LiveKit); see mm.startCall in the worker.
function matchCallLink(message) {
  const gateway = state.conn.callsGateway
  if (!gateway) return null
  const prefix = gateway + '/j/'
  const start = message.indexOf(prefix)
  if (start < 0) return null
  const invite = /^[\w-]+\.[\w-]+/.exec(message.slice(start + prefix.length))
  return invite ? [prefix + invite[0], invite[0]] : null
}
const CALL_REFRESH_MS = 15000
const callInfo = {} // invite -> { at, info } | 'loading'
const shownCalls = new Set()
const LINEAR_LINK_RE = /^https:\/\/linear\.app\/[\w-]+\/issue\/([A-Z][A-Z0-9]*-\d+)/
const pendingLinear = new Set()
// Team keys of Linear connected in Orca: bare "PET-123" in text becomes a chip only for these.
let linearIdRe = null

function linearChipHtml(id, url) {
  const info = state.linearInfo[id]
  if (!info || typeof info === 'string') {
    if (!info) pendingLinear.add(id)
    const inner = `<span class="li-chip-dot">◌</span><span class="li-chip-id">${escapeHtml(id)}</span>`
    return url ? `<a href="#" class="li-chip" data-ext-url="${url}">${inner}</a>` : `<span class="li-chip">${inner}</span>`
  }
  const dot = info.color ? ` style="color:${info.color}"` : ''
  const title = `${info.identifier}: ${info.title} · ${info.state}${info.assignee ? ` · ${info.assignee}` : ''}`
  return `<a href="#" class="li-chip type-${escapeHtml(info.stateType)}" data-ext-url="${escapeHtml(info.url)}" data-tip="${escapeHtml(title)}"><span class="li-chip-dot"${dot}>●</span><span class="li-chip-id">${escapeHtml(info.identifier)}</span><span class="li-chip-title">${escapeHtml(info.title)}</span><span class="li-chip-state">${escapeHtml(info.state)}</span></a>`
}

function unescapeHtml(str) {
  return str.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

function fileLinkHtml(match, inner = match) {
  const path = match.replace(/:\d+(:\d+)?$/, '')
  return `<a href="#" class="file-link" data-file-path="${path}" data-tip="Open in Orca's editor">${inner}</a>`
}

function linkHtml(url, label) {
  const li = LINEAR_LINK_RE.exec(unescapeHtml(url))
  if (li) return linearChipHtml(li[1], url)
  const gh = GH_LINK_RE.exec(unescapeHtml(url))
  if (!gh) return `<a href="#" data-ext-url="${url}">${label}</a>`
  const raw = unescapeHtml(url)
  const info = state.ghInfo[raw]
  if (!info) {
    pendingGithub.add(raw)
    const ref = gh[3] === 'commit' ? gh[4].slice(0, 7) : `#${gh[4]}`
    return `<a href="#" class="gh-chip" data-ext-url="${url}"><span class="gh-icon">${icon(gh[3] === 'pull' ? 'pr' : gh[3] === 'commit' ? 'commit' : 'issue', 'ic-xs')}</span>${escapeHtml(gh[2])}${escapeHtml(ref)}</a>`
  }
  if (info === 'loading' || info === 'none') {
    const ref = gh[3] === 'commit' ? gh[4].slice(0, 7) : `#${gh[4]}`
    return `<a href="#" class="gh-chip" data-ext-url="${url}"><span class="gh-icon">${icon(gh[3] === 'pull' ? 'pr' : gh[3] === 'commit' ? 'commit' : 'issue', 'ic-xs')}</span>${escapeHtml(gh[2])}${escapeHtml(ref)}</a>`
  }
  const kindIcon = icon({ pr: 'pr', issue: 'issue', commit: 'commit' }[info.kind] ?? 'issue', 'ic-xs')
  const stateLabel = { open: 'open', closed: 'closed', merged: 'merged', draft: 'draft', commit: 'commit' }[info.state] ?? info.state
  return `<a href="#" class="gh-chip state-${escapeHtml(info.state)}" data-ext-url="${url}" data-tip="${escapeHtml(`${info.repo} ${info.ref}: ${info.title} (${stateLabel})`)}"><span class="gh-icon">${kindIcon}</span><span class="gh-ref">${escapeHtml(info.ref)}</span><span class="gh-title">${escapeHtml(info.title)}</span><span class="gh-state">${escapeHtml(stateLabel)}</span></a>`
}

function formatInlineMarkdown(escapedText) {
  // Stash finished HTML in placeholders so later rules never touch it (paths inside URLs, etc.).
  const stash = []
  const keep = (html) => `\u0000S${stash.push(html) - 1}\u0000`
  let out = escapedText

  out = out.replace(/`([^`\n]+)`/g, (_, code) => {
    const whole = code.match(FILE_PATH_RE)
    return keep(whole && whole[0] === code ? `<code>${fileLinkHtml(code)}</code>` : `<code>${code}</code>`)
  })
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => keep(linkHtml(url, label)))
  out = out.replace(/(^|[\s(>])(https?:\/\/[^\s<)]+)/g, (_, pre, url) => `${pre}${keep(linkHtml(url, url))}`)
  if (linearIdRe) out = out.replace(linearIdRe, (_, pre, id) => `${pre}${keep(linearChipHtml(id, ''))}`)
  out = out.replace(/:([a-z0-9_+-]+):/g, (m, name) => emojiFor(name) ?? m)
  out = out.replace(/(^|[\s(])((?:[\w.-]+\/)+[\w.-]+\.\w+(?::\d+(?::\d+)?)?|[\w.-]+\.(?:tsx?|jsx?|py|go|rs|swift|kt|java|rb|json|md|ya?ml|toml|css|html|sh)(?::\d+)?)(?=[\s),.;:!?]|$)/g, (m, pre, path) => {
    const whole = path.match(FILE_PATH_RE)
    return whole && whole[0] === path ? `${pre}${keep(fileLinkHtml(path))}` : m
  })

  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
  out = out.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>')
  const myName = state.conn.me?.username?.toLowerCase()
  out = out.replace(/(^|[\s(])(@[\p{L}\p{M}\p{N}._-]+)/gu, (_, pre, mention) => {
    const name = mention.slice(1).toLowerCase()
    const isMe = name === myName || name === 'here' || name === 'channel' || name === 'all'
    return `${pre}<span class="mention-pill${isMe ? ' me' : ''}">${mention}</span>`
  })

  return out.replace(/\u0000S(\d+)\u0000/g, (_, i) => stash[Number(i)] ?? '')
}

const KEYWORDS = new Set(
  (
    'abstract as async await break case catch class const continue def default defer del delete do elif else enum export extends ' +
    'false finally fn for from func function go if impl import in interface is lambda let match mod mut new nil none null ' +
    'package pass private protected pub public raise return select self static struct super switch this throw throws trait true ' +
    'try type typeof undefined use var void where while with yield True False None'
  ).split(' ')
)
const CODE_TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#(?!include)[^\n]*|--[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d[\d_.xa-fA-F]*\b)|([A-Za-z_$][\w$]*)/g
const HASH_COMMENT_LANGS = new Set(['py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml', 'rb', 'ruby', 'dockerfile', 'tf'])
const DASH_COMMENT_LANGS = new Set(['sql', 'lua', 'haskell'])

function highlightCode(escapedCode, lang) {
  const code = unescapeHtml(escapedCode)
  const l = (lang || '').toLowerCase()
  if (l === 'diff' || (!l && /^(\+\+\+|---|@@)/m.test(code))) {
    return code
      .split('\n')
      .map((line) => {
        const cls = /^\+(?!\+\+)/.test(line) ? 'tok-add' : /^-(?!--)/.test(line) ? 'tok-del' : /^@@/.test(line) ? 'tok-hunk' : ''
        return cls ? `<span class="${cls}">${escapeHtml(line)}</span>` : escapeHtml(line)
      })
      .join('\n')
  }
  if (!l) return escapedCode
  let out = ''
  let last = 0
  for (const m of code.matchAll(CODE_TOKEN_RE)) {
    let [tok, comment, str, num, word] = m
    if (comment) {
      const isHash = comment.startsWith('#')
      const isDash = comment.startsWith('--')
      if ((isHash && !HASH_COMMENT_LANGS.has(l)) || (isDash && !DASH_COMMENT_LANGS.has(l))) continue
    }
    out += escapeHtml(code.slice(last, m.index))
    const cls = comment ? 'tok-com' : str ? 'tok-str' : num ? 'tok-num' : KEYWORDS.has(word) ? 'tok-kw' : null
    out += cls ? `<span class="${cls}">${escapeHtml(tok)}</span>` : escapeHtml(tok)
    last = m.index + tok.length
  }
  return out + escapeHtml(code.slice(last))
}

function renderMarkdown(raw) {
  if (!raw) return ''
  const escaped = escapeHtml(raw)
  const blocks = []
  const withPlaceholders = escaped.replace(/```([^\n]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = blocks.length
    const label = lang.trim() ? `<span class="code-lang">${lang.trim()}</span>` : ''
    blocks.push(`<pre>${label}<code>${highlightCode(code.replace(/\n$/, ''), lang.trim())}</code></pre>`)
    return `\u0000BLOCK${idx}\u0000`
  })

  const lines = withPlaceholders.split('\n')
  const htmlParts = []
  for (const line of lines) {
    const blockMatch = line.match(/^\u0000BLOCK(\d+)\u0000$/)
    if (blockMatch) {
      htmlParts.push(blocks[Number(blockMatch[1])] ?? '')
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      htmlParts.push(`<p class="h${heading[1].length}">${formatInlineMarkdown(heading[2])}</p>`)
    } else if (line.startsWith('&gt; ')) {
      htmlParts.push(`<blockquote>${formatInlineMarkdown(line.slice(5))}</blockquote>`)
    } else if (/^\s*[-*] /.test(line)) {
      htmlParts.push(`<p class="li">• ${formatInlineMarkdown(line.replace(/^\s*[-*] /, ''))}</p>`)
    } else if (!line.trim()) {
      htmlParts.push('<p></p>')
    } else {
      htmlParts.push(`<p>${formatInlineMarkdown(line)}</p>`)
    }
  }
  return htmlParts.join('')
}

const ATTACHMENT_COLORS = { good: 'var(--success)', warning: 'var(--warning)', danger: 'var(--danger)' }
const STATUS_COLORS = {
  firing: 'var(--danger)', alerting: 'var(--danger)', critical: 'var(--danger)', error: 'var(--danger)', failed: 'var(--danger)',
  warning: 'var(--warning)', pending: 'var(--warning)',
  resolved: 'var(--success)', ok: 'var(--success)', success: 'var(--success)',
}

// Bot message attachments (alerts, CI) as a card: a color bar, status pills, the title link, fields.
function attachmentHtml(a) {
  let title = a.title
  const pills = []
  for (let m; (m = title.match(/^\[([^\[\]]{1,24})\]\s*/)); title = title.slice(m[0].length)) pills.push(m[1])
  const status = pills.map((p) => STATUS_COLORS[p.toLowerCase().replace(/:\d+$/, '')]).find(Boolean)
  const color = ATTACHMENT_COLORS[a.color] ?? (/^#[0-9a-f]{3,8}$/i.test(a.color) ? a.color : status ?? 'var(--border)')
  const pillsHtml = pills
    .map((p) => `<span class="mm-att-pill" style="--att:${STATUS_COLORS[p.toLowerCase().replace(/:\d+$/, '')] ?? 'var(--muted)'}">${escapeHtml(p)}</span>`)
    .join('')
  const titleText = escapeHtml(title)
  const titleHtml = title ? (a.titleLink ? linkHtml(escapeHtml(a.titleLink), titleText) : titleText) : ''
  const fields = a.fields
    .map((f) => `<div class="mm-att-field ${f.short ? 'short' : ''}"><span>${escapeHtml(f.title)}</span>${renderMarkdown(f.value)}</div>`)
    .join('')
  return `<div class="mm-att" style="--att:${color}">
    ${a.pretext ? `<div class="mm-att-pretext">${renderMarkdown(a.pretext)}</div>` : ''}
    ${pillsHtml || titleHtml ? `<div class="mm-att-title">${pillsHtml}<b>${titleHtml}</b></div>` : ''}
    ${a.text ? `<div class="mm-att-text">${renderMarkdown(a.text)}</div>` : ''}
    ${fields ? `<div class="mm-att-fields">${fields}</div>` : ''}
    ${a.footer ? `<div class="mm-att-footer">${renderMarkdown(a.footer)}</div>` : ''}
  </div>`
}

function callCardHtml(message) {
  const m = matchCallLink(message || '')
  if (!m) return ''
  const invite = m[1]
  shownCalls.add(invite)
  const entry = callInfo[invite]
  const info = entry && entry !== 'loading' ? entry.info : null
  let claims = {}
  try {
    claims = JSON.parse(atob(invite.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')))
  } catch {}
  const expired = (info && !info.valid) || (claims.exp && claims.exp * 1000 < Date.now())
  const people = info?.participants ?? []
  const status = expired
    ? 'Link expired'
    : !info
      ? 'Checking…'
      : people.length
        ? `${people.length} in the call: ${people.map((p) => p.name).join(', ')}`
        : 'Nobody in the call'
  return `
    <div class="call-card ${people.length && !expired ? 'live' : ''}">
      <span class="call-card-icon">${icon('phone')}</span>
      <span class="call-card-main">
        <span class="call-card-title">${escapeHtml(claims.title ? `Call · ${claims.title}` : 'Call')}</span>
        <span class="call-card-status">${escapeHtml(status)}</span>
      </span>
      ${expired ? '' : `<button class="btn-primary btn-sm" data-join-call="${escapeHtml(m[0])}">Join</button>
      <button class="btn-ghost-sm" data-copy-call="${escapeHtml(m[0])}" data-tip="Copy the invite link">${icon('link')}</button>`}
    </div>`
}

// Older reports carry only the Markdown emitted by postAgentReport.
function agentPostHtml(post) {
  if (!state.conn.me || post.userId !== state.conn.me.id || post.attachments?.length) return ''
  const text = post.ownMessage || post.message
  if (post.orcaBotReply) {
    const reply = /^\*\*([\w-]+) · Orca\*\*\n\n([\s\S]+)$/.exec(text)
    if (reply) return `<div class="bot-answer">
      <div class="agent-line">${botAvatar(reply[1])}${escapeHtml(reply[1])}<small>Orca</small></div>
      ${renderMarkdown(reply[2])}</div>`
  }
  if (!/^(✅|❌|⏹)/u.test(text)) return ''
  const [head, ...lines] = text.split('\n')
  const match = /^(✅|❌|⏹)\uFE0F? Agent(?: \*\*([^*]+)\*\*)? (finished|failed|stopped)(?:: (.*))?$/u.exec(head)
  if (!match) return ''
  const [, mark, agent, outcome, title] = match
  const [symbol, glyph] = { finished: ['✅', 'check'], failed: ['❌', 'x'], stopped: ['⏹', 'pause'] }[outcome]
  if (mark !== symbol) return ''
  const work = /^Worktree: `([^`]+)` \((.+)\) · (\d+ (?:s|min|h \d+ min))$/.exec(lines[0] || '')
  if (work) lines.shift()
  const branch = work && (work[1] === work[2] ? work[1] : `${work[1]} (${work[2]})`)
  return `<div class="agent-report ${outcome}">
    <div class="agent-line">
      <span class="agent-status">${icon(glyph)}</span>
      <span>${agent ? escapeHtml(agent) : 'Agent'} ${outcome}</span>
      ${work ? `<time>${escapeHtml(work[3])}</time>` : ''}
    </div>
    ${title ? `<div class="agent-title">${renderMarkdown(title)}</div>` : ''}
    ${work ? `<div class="agent-branch">${icon('branch')}<span>${escapeHtml(branch)}</span></div>` : ''}
    ${lines.length ? renderMarkdown(lines.join('\n')) : ''}
  </div>`
}

function postBodyHtml(post) {
  return (agentPostHtml(post) || postBodyHtmlInner(post)) + callCardHtml(post.message)
}

function postBodyHtmlInner(post) {
  if (!post.attachments?.length) return renderMarkdown(post.message)
  return renderMarkdown(post.ownMessage) + post.attachments.map(attachmentHtml).join('')
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  return String(name || '?').slice(0, 2).toUpperCase()
}

function hueFor(id) {
  let h = 0
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

function formatTime(ms) {
  if (!ms) return ''
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function formatFullDate(ms) {
  return new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

function dayKey(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

function formatDay(ms) {
  const d = new Date(ms)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (dayKey(ms) === dayKey(today.getTime())) return 'Today'
  if (dayKey(ms) === dayKey(yesterday.getTime())) return 'Yesterday'
  const opts = { day: 'numeric', month: 'long' }
  if (d.getFullYear() !== today.getFullYear()) opts.year = 'numeric'
  return d.toLocaleDateString('en-US', opts)
}

function formatSize(bytes) {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function channelPrefix(ch) {
  if (ch.type === 'O') return '#'
  if (ch.type === 'P') return '🔒'
  if (ch.type === 'D') return '@'
  return '👥'
}

function activeChannel() {
  return state.channels.find((c) => c.id === state.activeChannelId) ?? null
}

function isSystemPost(post) {
  return typeof post.type === 'string' && post.type.startsWith('system_')
}

function scheduleRender() {
  if (renderQueued) return
  renderQueued = true
  requestAnimationFrame(() => {
    renderQueued = false
    render()
  })
}

function syncViewing() {
  const visible = document.visibilityState === 'visible'
  void request('mm.setViewing', {
      channelId: state.activeChannelId,
      rootId: state.activeThreadRootId,
      visible,
      // False when the person works in another app or another part of Orca: notify then.
      focused: document.hasFocus(),
    })
    .catch(() => undefined)
}

async function loadTeamsAndChannels(refresh = false) {
  const view = state
  const teamsRes = await request('mm.teams')
  if (view !== state) return
  view.teams = teamsRes.teams
  if (!view.selectedTeamId || !view.teams.some((t) => t.id === view.selectedTeamId)) {
    view.selectedTeamId = teamsRes.selectedTeamId || view.teams[0]?.id || null
  }
  if (view.selectedTeamId) {
    const chRes = await request('mm.channels', {
      teamId: view.selectedTeamId,
      refresh,
    })
    if (view !== state) return
    view.channels = chRes.channels
    view.categories = chRes.categories ?? []
    Object.assign(view.users, chRes.users)
    void request('mm.inbox')
      .then((res) => {
        view.inbox = res.items
        Object.assign(view.users, res.users)
        scheduleRender()
      })
      .catch(() => undefined)
    const dmUserIds = view.channels.map((c) => c.dmUserId).filter(Boolean)
    void request('mm.statuses', { userIds: dmUserIds })
      .then((res) => {
        Object.assign(view.statuses, res.statuses)
        scheduleRender()
      })
      .catch(() => undefined)
  }
}

async function openChannel(channelId) {
  const ch = state.channels.find((c) => c.id === channelId)
  const hasUnread = ch && (ch.unreadCount > 0 || ch.mentionCount > 0)
  state.activeChannelId = channelId
  state.activeThreadRootId = null
  state.reactPickerPostId = null
  state.feed = {
    order: [],
    posts: {},
    prevPostId: '',
    loading: true,
    newSince: hasUnread ? ch.lastViewedAt || 0 : 0,
  }
  render()
  syncViewing()

  try {
    const res = await request('mm.posts', { channelId, perPage: 60 })
    // Another channel was opened meanwhile: its feed is not ours to replace.
    if (state.activeChannelId !== channelId) return
    state.feed = {
      ...state.feed,
      order: res.order,
      posts: res.posts,
      prevPostId: res.prevPostId,
      loading: false,
    }
    Object.assign(state.users, res.users)
    if (hasUnread) {
      ch.unreadCount = 0
      ch.mentionCount = 0
      void request('mm.markRead', { channelId }).catch(() => undefined)
    }
  } catch (err) {
    if (state.activeChannelId !== channelId) return
    state.feed.loading = false
    state.conn.error = err.message || 'Could not load messages'
  }
  pendingScroll = state.feed.newSince ? 'new-line' : 'bottom'
  render()
  loadVisibleMedia(Object.values(state.feed.posts))
}

async function loadOlderPosts() {
  if (!state.activeChannelId || state.feed.loading || !state.feed.order.length || !state.feed.prevPostId) {
    return
  }
  const channelId = state.activeChannelId
  const oldestId = state.feed.order[state.feed.order.length - 1]
  state.feed.loading = true
  scheduleRender()
  try {
    const res = await request('mm.posts', {
      channelId,
      before: oldestId,
      perPage: 40,
    })
    if (state.activeChannelId !== channelId) return
    const existing = new Set(state.feed.order)
    const added = res.order.filter((id) => !existing.has(id))
    state.feed.order = [...state.feed.order, ...added]
    Object.assign(state.feed.posts, res.posts)
    Object.assign(state.users, res.users)
    state.feed.prevPostId = res.prevPostId
    loadVisibleMedia(Object.values(res.posts))
  } finally {
    state.feed.loading = false
    render()
  }
}

async function openThread(rootId) {
  // The worker marks it read on the server when it loads the thread.
  markThreadReadLocally(rootId)
  state.activeThreadRootId = rootId
  state.reactPickerPostId = null
  state.thread = { order: [], posts: {}, loading: true }
  render()
  syncViewing()
  try {
    const res = await request('mm.thread', { rootId })
    if (state.activeThreadRootId !== rootId) return
    state.thread = { order: res.order, posts: res.posts, loading: false }
    Object.assign(state.users, res.users)
    loadVisibleMedia(Object.values(state.thread.posts))
  } catch (err) {
    if (state.activeThreadRootId !== rootId) return
    state.thread.loading = false
    state.conn.error = err.message || 'Could not open the thread'
  }
  pendingScroll = 'bottom'
  render()
}

function loadVisibleMedia(posts) {
  for (const post of posts) {
    for (const file of post.files ?? []) {
      if (!file.hasPreviewImage || isVideo(file)) continue
      const cache = state.mediaCache
      if (cache[file.id]) continue
      cache[file.id] = 'loading'
      void fetchFileBytes(file.id, null, 'thumbnail')
        .then(({ data, mimeType }) => {
          cache[file.id] = `data:${imageType(mimeType)};base64,${bytesToBase64(data)}`
        })
        .catch(() => {
          cache[file.id] = 'error'
        })
        .finally(scheduleRender)
    }
  }
}

function avatarHtml(userId, name, size = 'md') {
  const cached = state.avatarCache[userId]
  if (!cached && userId) {
    state.avatarCache[userId] = 'loading'
    void request('mm.avatar', { userId })
      .then((res) => {
        state.avatarCache[userId] = `data:${res.mimeType};base64,${res.base64}`
        scheduleRender()
      })
      .catch(() => {
        state.avatarCache[userId] = 'error'
      })
  }
  if (cached && cached.startsWith('data:')) {
    return `<img class="avatar ${size}" src="${cached}" alt="" />`
  }
  return `<span class="avatar ${size}" style="--hue:${hueFor(userId)}">${escapeHtml(initials(name))}</span>`
}

function base64ToBytes(b64) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

async function saveDownload(fileId) {
  const dl = state.downloads[fileId]
  if (!dl?.data) return
  try {
    await orca.files?.saveAs({ suggestedName: dl.name, mimeType: dl.mimeType, data: dl.data })
    delete state.downloads[fileId]
  } catch (err) {
    dl.error = err.message || 'Could not save the file'
  }
  render()
}

/** Downloads a whole file in chunks (the worker caps one answer at 1 MiB). */
async function fetchFileBytes(fileId, onProgress, kind, current = () => true) {
  let data, mimeType
  let offset = 0
  let chunkCount = 1
  for (let index = 0; index < chunkCount; index++) {
    const res = await request('mm.fileChunk', { fileId, index, kind }, { timeoutMs: 65000 })
    if (!current()) throw new Error('Viewer closed')
    if (index === 0) {
      data = new Uint8Array(res.size)
      mimeType = res.mimeType
      chunkCount = res.chunkCount
    }
    const bytes = base64ToBytes(res.base64)
    data.set(bytes, offset)
    offset += bytes.byteLength
    onProgress?.((index + 1) / chunkCount)
  }
  if (offset !== data.length) throw new Error('Incomplete file')
  return { data, mimeType }
}

async function downloadFile(fileId, name, mimeType) {
  const clickedAt = Date.now()
  state.downloads[fileId] = { progress: 0 }
  render()
  try {
    const { data } = await fetchFileBytes(fileId, (progress) => {
      state.downloads[fileId] = { progress }
      scheduleRender()
    })
    state.downloads[fileId] = { progress: 1, data: data.buffer, name, mimeType }
    // The save dialog needs a recent click; a slow download waits for a second click.
    if (Date.now() - clickedAt < 3000) {
      await saveDownload(fileId)
      return
    }
  } catch (err) {
    state.downloads[fileId] = { error: err.message || 'Could not download the file' }
  }
  render()
}

function draftKey() {
  return state.activeThreadRootId ? `thread:${state.activeThreadRootId}` : `ch:${state.activeChannelId}`
}

function saveDraftsSoon() {
  clearTimeout(draftsTimer)
  const { drafts, conn } = state
  if (!conn.accountPrefix) return
  draftsTimer = setTimeout(() => {
    draftsTimer = null
    const value = {}
    for (const [k, v] of Object.entries(drafts)) if (v && v.trim()) value[k] = v
    void orca.host.call('storage.set', { key: conn.accountPrefix + 'drafts', value }).catch(() => undefined)
  }, 600)
}

function bytesToBase64(bytes) {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

async function uploadFiles(files) {
  const channelId = state.activeChannelId
  if (!channelId || !files.length) return
  const key = draftKey()
  const list = (state.attachments[key] ??= [])
  for (const file of files) {
    const item = {
      localId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: file.name || 'image.png',
      progress: 0,
      fileId: null,
      error: null,
    }
    list.push(item)
    render()
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const count = Math.max(1, Math.ceil(bytes.byteLength / UPLOAD_CHUNK_BYTES))
      for (let index = 0; index < count; index++) {
        item.chunk = `${index + 1}/${count}`
        const res = await request('mm.uploadChunk', {
          uploadId: item.localId,
          index,
          base64: bytesToBase64(bytes.subarray(index * UPLOAD_CHUNK_BYTES, (index + 1) * UPLOAD_CHUNK_BYTES)),
          done: index === count - 1,
          channelId,
          name: item.name,
          mimeType: file.type || 'application/octet-stream',
        }, { timeoutMs: 120000 })
        item.progress = (index + 1) / count
        if (res.file) item.fileId = res.file.id
        scheduleRender()
      }
    } catch (err) {
      item.error = err.message || 'Upload failed'
      state.conn.error = `Could not upload ${item.name}: ${item.error}`
      void request('mm.clientLog', {
          message: `upload ${item.name} (${file.size} B, ${file.type}) failed at chunk ${item.chunk ?? '-'}: ${err.code ?? ''} ${item.error}`,
        })
        .catch(() => undefined)
    }
    scheduleRender()
  }
}

async function sendCurrentMessage(rootId) {
  if (!state.activeChannelId) return
  const key = rootId ? `thread:${rootId}` : `ch:${state.activeChannelId}`
  const text = (state.drafts[key] ?? '').trim()
  const attachments = state.attachments[key] ?? []
  if (attachments.some((a) => !a.fileId && !a.error)) {
    state.conn.error = 'Wait until the files finish uploading'
    render()
    return
  }
  const fileIds = attachments.filter((a) => a.fileId).map((a) => a.fileId)
  if (!text && !fileIds.length) return
  state.drafts[key] = ''
  state.attachments[key] = []
  state.ac = null
  saveDraftsSoon()
  render()
  try {
    const res = await request('mm.sendPost', {
      channelId: state.activeChannelId,
      message: text,
      rootId,
      fileIds,
    })
    pendingScroll = 'bottom'
    appendPostLocally(res.post)
  } catch (err) {
    state.drafts[key] = text
    state.attachments[key] = attachments
    state.conn.error = err.message || 'Could not send the message'
    render()
  }
}

async function saveEdit(pid) {
  const msg = state.editDraft.trim()
  if (!msg) return
  try {
    const res = await request('mm.updatePost', { postId: pid, message: msg })
    if (state.feed.posts[pid]) state.feed.posts[pid] = withReplyCount(res.post, state.feed.posts[pid])
    if (state.thread.posts[pid]) state.thread.posts[pid] = res.post
    state.editingPostId = null
    pendingFocus = 'composer-input'
  } catch (err) {
    state.conn.error = err.message || 'Could not edit the message'
  }
  render()
}

function editLastOwnPost() {
  const meId = state.conn.me?.id
  const candidates = state.activeThreadRootId
    ? Object.values(state.thread.posts)
    : state.feed.order.map((id) => state.feed.posts[id]).filter((p) => p && !p.rootId)
  const last = candidates
    .filter((p) => p.userId === meId && !isSystemPost(p))
    .sort((a, b) => b.createAt - a.createAt)[0]
  if (!last) return false
  state.editingPostId = last.id
  state.editDraft = last.message
  pendingFocus = 'edit-textarea'
  render()
  return true
}

function cacheBots(bots, routes) {
  state.botRoster = bots.flatMap(bot => {
    const route = routes.find(r => r.id === bot.id && r.name === bot.name && !r.disabled)
    return route && !bot.paused ? [{ ...route, ...bot }] : []
  })
}

function outfitSprite(outfit, [x, y, w, h], [left, top, width, height]) {
  const [sw, sh] = outfit.sheet
  const style = `left:${left / 128 * 100}%;top:${top / 128 * 100}%;width:${width / 128 * 100}%;height:${height / 128 * 100}%`
  return `<span class="bot-layer" style="${style}"><img alt="" src="${escapeHtml(outfit.image)}"
    style="width:${sw / w * 100}%;height:${sh / h * 100}%;left:${-x / w * 100}%;top:${-y / h * 100}%"></span>`
}

function botAvatar(name, bot = state.botRoster.find(b => b.name === name)) {
  const picture = bot?.picture
  const letters = name.slice(0, 2).toUpperCase()
  const hue = [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 0)
  const bg = bot?.color || `hsl(${hue} 49% 36%)`
  const outfit = bot?.outfit
  const face = outfit?.faceRect ? outfitSprite(outfit, outfit.faceRect, [0, 0, 128, 128]) : /^data:image\/(webp|png);base64,/.test(picture)
    ? `<img alt="" src="${escapeHtml(picture)}">` : escapeHtml(picture || letters)
  return `<span class="bot-face" aria-hidden="true" style="background:${escapeHtml(bg)}">${face}${outfit ? outfitSprite(outfit, outfit.rect, outfit.at) : ""}</span>`
}

function botMatches(query) {
  const key = query.normalize('NFC').toLowerCase()
  return state.botRoster.flatMap(bot => {
    if (bot.channelId && bot.channelId !== state.activeChannelId) return []
    return [bot.name, ...(bot.aliases || [])]
      .filter(name => name.toLowerCase().startsWith(key))
      .map(name => ({
        bot, label: `@${name}`, insert: `@${name} `,
        sub: name === bot.name ? 'Orca bot' : `Orca · @${bot.name}`,
        rank: name.toLowerCase() === key ? 0 : name === bot.name ? 1 : 2,
      }))
  }).sort((a, b) => a.rank - b.rank).slice(0, 8)
}

function updateAutocomplete(el) {
  const caret = el.selectionStart
  const before = el.value.slice(0, caret)
  const mention = before.match(/(^|\s)@([\p{L}\p{M}\p{N}_.-]*)$/u)
  if (mention) {
    const query = mention[2]
    const start = caret - query.length - 1
    const seq = ++acSeq
    const bots = before.slice(0, start).trim() ? [] : botMatches(query)
    const previous = state.ac
    state.ac = bots.length ? { start, end: caret, items: bots, index: 0 } : null
    if (previous || bots.length) render()
    setTimeout(async () => {
      if (seq !== acSeq) return
      const res = await request('mm.users', { query }).catch(() => ({ users: [] }))
      if (seq !== acSeq) return
      const lower = query.toLowerCase()
      const users = res.users.slice(0, 8).map((u) => ({
        label: `@${u.username}`,
        sub: u.displayName !== u.username ? u.displayName : '',
        insert: `@${u.username} `,
        userId: u.id,
      }))
      const specials = [
        ['here', 'everyone online'],
        ['channel', 'everyone in the channel'],
        ['all', 'everyone in the channel'],
      ]
        .filter(([name]) => name.startsWith(lower))
        .map(([name, sub]) => ({ label: `@${name}`, sub, insert: `@${name} ` }))
      const items = [...bots, ...users, ...specials].slice(0, 8)
      const input = document.getElementById('composer-input')
      if (input?.selectionStart !== caret || input.value.slice(0, caret) !== before) return
      state.ac = items.length ? { start, end: caret, items, index: state.ac?.index || 0 } : null
      render()
    }, 120)
    return
  }
  const emoji = before.match(/(^|\s):([a-z0-9_+-]{2,})$/)
  if (emoji) {
    acSeq++
    const query = emoji[2]
    const items = Object.keys(EMOJI)
      .filter((name) => name.includes(query))
      .sort((a, b) => Number(!a.startsWith(query)) - Number(!b.startsWith(query)))
      .slice(0, 8)
      .map((name) => ({ label: `${EMOJI[name]}  :${name}:`, sub: '', insert: `:${name}: ` }))
    state.ac = items.length ? { start: caret - query.length - 1, end: caret, items, index: 0 } : null
    render()
    return
  }
  acSeq++
  if (state.ac) {
    state.ac = null
    render()
  }
}

function applyAutocomplete(index) {
  const ac = state.ac
  const item = ac?.items[index]
  if (!item) return
  acSeq++
  const key = draftKey()
  const value = state.drafts[key] ?? ''
  state.drafts[key] = value.slice(0, ac.start) + item.insert + value.slice(ac.end)
  state.ac = null
  pendingFocus = 'composer-input'
  pendingCaret = ac.start + item.insert.length
  saveDraftsSoon()
  render()
}

// Edit events carry reply_count 0; keep the count the channel feed already knows.
function withReplyCount(post, prev) {
  return { ...post, replyCount: Math.max(post.replyCount || 0, prev?.replyCount || 0) }
}

function appendPostLocally(post) {
  if (post.channelId !== state.activeChannelId) return
  if (!post.rootId) {
    if (!state.feed.posts[post.id]) {
      state.feed.order = [post.id, ...state.feed.order]
    }
    state.feed.posts[post.id] = post
  } else {
    const root = state.feed.posts[post.rootId]
    if (root && !state.thread.posts[post.id]) {
      root.replyCount = (root.replyCount || 0) + 1
    }
    if (state.activeThreadRootId === post.rootId) {
      if (!state.thread.posts[post.id]) {
        state.thread.order = [...state.thread.order, post.id]
      }
      state.thread.posts[post.id] = post
    }
  }
  loadVisibleMedia([post])
  render()
}

function findPost(postId) {
  return state.thread.posts[postId] || state.feed.posts[postId] || null
}

function applyReaction(postId, reaction, added) {
  for (const store of [state.feed.posts, state.thread.posts]) {
    const post = store[postId]
    if (!post) continue
    const rest = (post.reactions ?? []).filter(
      (r) => !(r.userId === reaction.userId && r.emojiName === reaction.emojiName)
    )
    post.reactions = added ? [...rest, reaction] : rest
  }
}

async function toggleReaction(postId, emojiName) {
  const meId = state.conn.me?.id
  const post = findPost(postId)
  if (!meId || !post) return
  const add = !(post.reactions ?? []).some((r) => r.userId === meId && r.emojiName === emojiName)
  applyReaction(postId, { userId: meId, emojiName }, add)
  state.reactPickerPostId = null
  render()
  try {
    await request('mm.react', { postId, emojiName, add })
  } catch (err) {
    applyReaction(postId, { userId: meId, emojiName }, !add)
    state.conn.error = err.message || 'Could not add the reaction'
    render()
  }
}

function renderTopbar() {
  // The sign-in form owns its title and error message.
  if (!state.conn.me) return state.conn.status === 'reconnecting' ? '<div class="banner">Reconnecting to the server…</div>' : ''
  const ch = activeChannel()
  const isThread = Boolean(state.activeThreadRootId)

  if (!ch) {
    const me = state.conn.me
    const teamSelect =
      state.teams.length > 1
        ? `<select id="team-select" class="select team-select" aria-label="Team">${state.teams
            .map(
              (t) =>
                `<option value="${escapeHtml(t.id)}" ${t.id === state.selectedTeamId ? 'selected' : ''}>${escapeHtml(t.displayName)}</option>`
            )
            .join('')}</select>`
        : ''
    return `
      <div class="home-top">
        ${teamSelect}
        <button id="btn-switcher" class="searchbar" data-tip="Search channels, people and messages" data-tip-key="⌘K">${icon('search')}<span>Search or jump to…</span><kbd>⌘K</kbd></button>
        <button id="btn-focus" class="icon-btn ${state.conn.focus?.active ? 'on' : ''}" data-tip="${state.conn.focus?.manual ? 'Leave focus' : 'Focus: hold notifications, DMs come through'}">${icon('moon')}</button>
        ${state.conn.callsGateway ? `<button id="btn-call-picker" class="icon-btn" data-tip="Start a call with a person or channel">${icon('phone')}</button>` : ''}
        <button id="btn-new-dm" class="icon-btn" data-tip="New direct message">${icon('messagePlus')}</button>
        <button id="btn-settings" class="me-btn ${state.conn.focus?.active ? 'focus' : ''}" data-tip="Settings · ${escapeHtml(state.conn.status)}">${avatarHtml(me.id, me.displayName, 'lg')}<span class="dot ${state.conn.status}"></span></button>
      </div>
      ${renderFocusBanner()}
      ${renderConnBanners()}
    `
  }

  const leading =
    ch.type === 'D' && ch.dmUserId
      ? avatarHtml(ch.dmUserId, ch.displayName, 'md')
      : `<span class="ch-glyph">${escapeHtml(channelPrefix(ch))}</span>`
  const sub = isThread ? `${channelPrefix(ch)} ${ch.displayName}` : ch.header || ch.purpose
  return `
    <div class="topbar">
      <div class="topbar-left">
        <button id="${isThread ? 'btn-back-feed' : 'btn-back-channels'}" class="icon-btn" data-tip="${isThread ? 'Back to channel' : 'Home'}">${icon('arrowLeft')}</button>
        ${isThread ? '' : leading}
        <div class="topbar-titles">
          <span class="topbar-title">${isThread ? 'Thread' : `${escapeHtml(channelPrefix(ch))} ${escapeHtml(ch.displayName)}`}</span>
          ${sub ? `<span class="topbar-sub" data-tip="${escapeHtml(sub)}">${escapeHtml(sub)}</span>` : ''}
        </div>
      </div>
      <div class="topbar-actions">
        ${isThread ? '' : `<button id="btn-summary" class="icon-btn ${state.summary?.key === currentViewKey() ? 'on' : ''}" data-tip="What did I miss? Summary of new messages">${icon('sparkles')}</button>`}
        ${state.conn.callsGateway ? `<button id="btn-call" class="icon-btn" data-tip="${isThread ? 'Start a call and post its link in this thread' : 'Start a call and post its invite link here'}"${state.startingCall ? ' disabled' : ''}>${icon('phone')}</button>` : ''}
        ${!isThread && state.orca.workspace ? bindButtonHtml(ch) : ''}
        <button id="btn-switcher" class="icon-btn" data-tip="Search channels, people and messages" data-tip-key="⌘K">${icon('search')}</button>
      </div>
    </div>
    ${renderFocusBanner()}
    ${renderSummaryCard()}
    ${renderConnBanners()}
  `
}

function renderConnBanners() {
  return `
    ${state.conn.status === 'reconnecting' ? `<div class="banner">Reconnecting to the server…</div>` : ''}
    ${state.conn.error ? `<div class="banner error"><span>${escapeHtml(state.conn.error)}</span><button id="btn-dismiss-error" class="icon-btn" data-tip="Hide">${icon('x')}</button></div>` : ''}
  `
}

function boundChannelId() {
  const ws = state.orca.workspace
  return ws ? state.orca.bindings[ws.id] ?? null : null
}

function bindButtonHtml(ch) {
  const ws = state.orca.workspace
  const bound = boundChannelId() === ch.id
  const title = bound
    ? `Unbind from worktree "${ws.name}"`
    : `Bind to worktree "${ws.name}": the channel opens when you switch to this branch`
  return `<button id="btn-bind" class="icon-btn ${bound ? 'on' : ''}" data-tip="${escapeHtml(title)}">${icon('link')}</button>`
}

function renderFocusBanner() {
  const f = state.conn.focus
  if (!state.conn.me || !f?.active) return ''
  const why = f.manual ? 'Focus' : 'Focus while agents work'
  return `
    <div class="banner focus-banner">
      ${icon('moon')}
      <span>${why} · DMs come through, ${f.held ? `${f.held} held for the digest` : 'the rest waits for the digest'}</span>
      ${f.manual ? '<button id="btn-focus-off" class="btn-ghost-sm">Leave</button>' : ''}
    </div>
  `
}

function renderSummaryCard() {
  const sm = state.summary
  if (!sm || sm.key !== currentViewKey()) return ''
  const body = sm.loading
    ? `<div class="summary-loading"><span class="spinner"></span>Reading ${sm.count ? `${sm.count} ` : ''}messages…</div>`
    : sm.error
      ? `<div class="error-box">${escapeHtml(sm.error)}</div>`
      : `<div class="post-body summary-body">${renderMarkdown(sm.text)}</div>`
  return `
    <div class="summary-card">
      <div class="summary-head">
        <span>✦ ${sm.rootId ? 'Thread summary' : sm.since ? 'What you missed' : 'Last 24 hours'}${!sm.loading && sm.count ? ` · ${sm.count} msgs` : ''}</span>
        <button id="btn-close-summary" class="icon-btn" data-tip="Hide">${icon('x')}</button>
      </div>
      ${body}
      ${!sm.loading && !sm.error && sm.count ? `<button id="btn-summary-linear" class="btn-ghost-sm summary-linear">${icon('listTodo')}Create issues</button>` : ''}
    </div>
  `
}

async function runSummary() {
  const key = currentViewKey()
  const channelId = state.activeChannelId
  if (!channelId) return
  const rootId = state.activeThreadRootId || undefined
  const since = rootId ? 0 : state.feed.newSince || 0
  const unreadCount = Object.values(state.feed.posts).filter((p) => since && p.createAt > since).length
  state.summary = {
    key,
    loading: true,
    rootId,
    since,
    count: rootId ? state.thread.order.length : unreadCount,
    src: { channelId, rootId, since: rootId ? 0 : since || Date.now() - 86400000 },
  }
  render()
  try {
    const res = await request(
      'mm.summarize',
      { channelId, since: since || Date.now() - 86400000, rootId },
      { timeoutMs: 120000 }
    )
    if (state.summary?.key !== key) return
    state.summary = { ...state.summary, loading: false, text: res.text, count: res.count }
  } catch (err) {
    if (state.summary?.key !== key) return
    state.summary = { ...state.summary, loading: false, error: err.message || 'Could not make the summary' }
  }
  render()
}

function renderLogin() {
  return `
    <div class="login-wrap">
      <div>
        <h2 class="login-title">Mattermost</h2>
        <p class="login-sub">Enter your team’s Mattermost address. Your password is not saved to disk.</p>
      </div>
      ${state.loginError || state.conn.error ? `<div class="error-box">${escapeHtml(state.loginError || state.conn.error)}</div>` : ''}
      <form id="login-form" class="field" style="gap:10px">
        <div class="field">
          <label for="f-url">Server URL</label>
          <input id="f-url" class="input" type="url" required value="${escapeHtml(state.loginForm.serverUrl)}" placeholder="https://chat.example.org" />
        </div>
        <div class="field">
          <label for="f-login">Email or username</label>
          <input id="f-login" class="input" type="text" required value="${escapeHtml(state.loginForm.loginId)}" placeholder="name@company.com" />
        </div>
        <div class="field">
          <label for="f-pass">Password</label>
          <input id="f-pass" class="input" type="password" required value="${escapeHtml(state.loginForm.password)}" />
        </div>
        ${
          state.mfaRequired
            ? `<div class="field">
                <label for="f-mfa">MFA code</label>
                <input id="f-mfa" class="input" type="text" value="${escapeHtml(state.loginForm.mfaToken)}" placeholder="123456" />
              </div>`
            : ''
        }
        <button class="btn-primary" type="submit" ${state.loginLoading ? 'disabled' : ''}>
          ${state.loginLoading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <div class="setup-login">${helpLink(mattermostInstall, "Don't have a Mattermost server?")}
        <button id="btn-setup" class="btn-secondary">Setup &amp; Help</button>
      </div>
    </div>
  `
}

function isUnread(c) {
  return c.mentionCount > 0 || (c.unreadCount > 0 && !c.muted)
}

function channelItemHtml(c) {
  const badge =
    c.mentionCount > 0
      ? `<span class="badge mention">${c.mentionCount}</span>`
      : c.unreadCount > 0 && !c.muted
        ? `<span class="badge">${c.unreadCount}</span>`
        : ''
  const leading =
    c.type === 'D' && c.dmUserId
      ? `<span class="avatar-wrap">${avatarHtml(c.dmUserId, c.displayName, 'sm')}<span class="status-dot ${escapeHtml(state.statuses[c.dmUserId] || 'offline')}"></span></span>`
      : `<span class="channel-prefix">${channelPrefix(c)}</span>`
  const classes = ['channel-item']
  if (isUnread(c)) classes.push('unread')
  if (c.muted) classes.push('muted')
  if (c.id === state.activeChannelId) classes.push('active')
  const p = c.preview
  const author = p ? state.users[p.userId] : null
  const who = p ? (p.userId === state.conn.me?.id ? 'You' : author?.displayName || author?.username || '') : ''
  // The last message is a hover hint only: previews under every name made the list hard to scan.
  const hint = p ? `${c.type === 'D' && who !== 'You' ? '' : `${who}: `}${plainPreview(p.text).slice(0, 200)}` : ''
  const title = [c.muted ? 'Muted' : '', hint].filter(Boolean).join(' · ')
  return `
    <button class="${classes.join(' ')}" data-channel-id="${escapeHtml(c.id)}" ${title ? `data-tip="${escapeHtml(title)}"` : ''}>
      <span class="channel-name-wrap">
        ${leading}
        <span class="channel-text">
          <span class="channel-line">
            <span class="channel-name">${escapeHtml(c.displayName)}</span>
            ${c.id === boundChannelId() ? `<span class="bound-mark" data-tip="Bound to the current worktree">${icon('link', 'ic-xs')}</span>` : ''}
            ${p ? `<span class="channel-time">${escapeHtml(formatShortWhen(p.at))}</span>` : ''}
          </span>
        </span>
      </span>
      ${badge}
      <span class="channel-more" data-channel-menu="${escapeHtml(c.id)}" data-tip="Channel actions · right click">${icon('more')}</span>
    </button>
    ${state.channelMenu?.channelId === c.id ? channelMenuHtml(c) : ''}
  `
}

const CATEGORY_DEFAULT_TITLES = { favorites: 'Favorites', channels: 'Channels', direct_messages: 'Direct messages' }

function channelMenuHtml(c) {
  const id = escapeHtml(c.id)
  const isDm = c.type === 'D' || c.type === 'G'
  const current = state.categories.find((cat) => cat.channelIds.includes(c.id))
  const favorites = state.categories.find((cat) => cat.type === 'favorites')
  const home = state.categories.find((cat) => cat.type === (isDm ? 'direct_messages' : 'channels'))
  const item = (action, label, extra = '', cls = '') =>
    `<button class="menu-item ${cls}" data-ch-action="${action}" data-ch-id="${id}" ${extra}>${label}</button>`
  const rows = state.conn.callsGateway ? [item('call', 'Start a call')] : []
  if (isUnread(c)) rows.push(item('read', 'Mark as read'))
  rows.push(c.muted ? item('unmute', 'Unmute') : item('mute', 'Mute'))
  if (favorites && current?.id === favorites.id && home) {
    rows.push(item('move', 'Remove from favorites', `data-cat-id="${escapeHtml(home.id)}"`))
  } else if (favorites) {
    rows.push(item('move', 'Add to favorites', `data-cat-id="${escapeHtml(favorites.id)}"`))
  }
  // Mattermost keeps channels out of the DM category and DMs out of the channels category.
  const targets = state.categories.filter(
    (cat) =>
      cat.id !== current?.id &&
      cat.type !== 'favorites' &&
      cat.type !== (isDm ? 'channels' : 'direct_messages')
  )
  rows.push('<div class="menu-label">Move to</div>')
  for (const cat of targets) {
    const title = cat.type === 'custom' ? cat.displayName : CATEGORY_DEFAULT_TITLES[cat.type] || cat.displayName
    rows.push(item('move', escapeHtml(title), `data-cat-id="${escapeHtml(cat.id)}"`))
  }
  rows.push(
    state.channelMenu.newCategory
      ? `<input id="new-cat-input" class="input input-sm" placeholder="Category name, Enter to create" data-ch-id="${id}" />`
      : item('new-category', 'New category…')
  )
  rows.push('<div class="menu-sep"></div>')
  if (isDm) {
    rows.push(item('hide', 'Close conversation', 'title="Hide it from the list until a new message arrives"'))
  } else {
    rows.push(
      state.channelMenu.leaveArmed
        ? item('leave', 'Click again to leave', '', 'danger armed')
        : item('leave', 'Leave channel', '', 'danger')
    )
  }
  return `<div class="channel-menu" id="channel-menu">${rows.join('')}</div>`
}

async function runChannelAction(channelId, action, categoryId, name) {
  const leaving = action === 'leave' || action === 'hide'
  state.channelMenu = null
  render()
  try {
    if (action === 'read') {
      // The worker sends the new counters in mm.channelChanged: no need to reload the list.
      await request('mm.markRead', { channelId })
    } else {
      await request('mm.channelAction', { channelId, action, ...(categoryId ? { categoryId } : {}), ...(name ? { name } : {}) })
      if (leaving && state.activeChannelId === channelId) {
        state.activeChannelId = null
        state.activeThreadRootId = null
        syncViewing()
      }
      await loadTeamsAndChannels(false)
    }
  } catch (err) {
    state.conn.error = err.message || 'Could not change the channel'
  }
  render()
}

// One line of plain text from markdown: no markers, emoji codes as emoji.
function plainPreview(text) {
  return String(text)
    .replace(/:([a-z0-9_+-]+):/g, (m, name) => emojiFor(name) ?? m)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/[*_~`>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function formatShortWhen(ms) {
  if (!ms) return ''
  const today = dayKey(Date.now())
  const yesterday = dayKey(Date.now() - 86400000)
  const key = dayKey(ms)
  if (key === today) return formatTime(ms)
  if (key === yesterday) return 'yesterday'
  return new Date(ms).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })
}

function snoozeHtml(item) {
  const k = escapeHtml(item.key)
  return `
    <span class="snooze-wrap">
      <button class="btn icon" data-snooze-menu="${k}" data-tip="Remind me later">${icon('alarm')}</button>
      ${
        state.snoozeMenu === item.key
          ? `<span class="snooze-menu">
               <button class="menu-item" data-snooze="${k}" data-snooze-for="3600000">In 1 hour</button>
               <button class="menu-item" data-snooze="${k}" data-snooze-for="10800000">In 3 hours</button>
               <button class="menu-item" data-snooze="${k}" data-snooze-for="tomorrow">Tomorrow at 9:00</button>
             </span>`
          : ''
      }
    </span>`
}

function ago(ms) {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60000))
  if (min < 1) return 'now'
  if (min < 60) return `${min} min`
  if (min < 24 * 60) return `${Math.round(min / 60)} h`
  return formatShortWhen(ms)
}

function whereName(item) {
  return item.channelType === 'D' || item.channelType === 'G' ? item.channelName : `#${item.channelName}`
}

/** A thread with unread replies, on the Threads tab. */
function inboxCardHtml(item) {
  const author = state.users[item.post.userId]
  const name = author?.displayName || author?.username || 'User'
  const pill = item.count > 1 ? `<span class="count">${item.count}</span>` : ''
  const replying = state.inboxReply?.key === item.key
  const k = escapeHtml(item.key)
  const body = postBodyHtml(item.post) || (item.post.files.length ? `📎 ${escapeHtml(item.post.files[0].name)}` : '')
  return `
    <article class="card kind-thread" data-inbox-key="${k}">
      <div class="card-head">
        <span class="card-glyph">${escapeHtml(item.channelType === 'P' ? '🔒' : '#')}</span>
        <div class="card-who"><b>${escapeHtml(`${whereName(item)} › thread`)}</b><small>${escapeHtml(`${name} · ${ago(item.at)}`)}</small></div>
        ${pill}
      </div>
      <div class="card-msg post-body"><span class="card-author">${escapeHtml(name)}:</span> ${body}</div>
      ${
        replying
          ? `<div class="card-reply">
               <textarea id="inbox-reply-input" class="textarea" rows="2" placeholder="Reply in thread · Enter to send, Esc to cancel">${escapeHtml(state.inboxReply.text)}</textarea>
               <button class="btn primary send" data-inbox-send="${k}" aria-label="Send">${icon('arrowUp')}</button>
             </div>`
          : ''
      }
      <div class="card-actions">
        ${replying ? '' : `<button class="btn primary" data-inbox-reply="${k}" data-tip="Reply here without opening">${icon('reply')}Reply</button>`}
        <button class="btn" data-inbox-done="${k}" data-tip="Mark as read and remove">${icon('check')}Done</button>
        ${snoozeHtml(item)}
        ${threadActionsHtml(item.rootId)}
        <button class="btn icon" data-inbox-open="${k}" data-tip="Open the conversation">${icon('open')}</button>
      </div>
    </article>
  `
}

function homeTabsHtml() {
  const threads = state.inbox.length
  const tab = (id, label, n) =>
    `<button class="${state.homeTab === id ? 'on' : ''}" role="tab" aria-selected="${state.homeTab === id}" data-home-tab="${id}">${label}${n ? ` · <b>${n}</b>` : ''}</button>`
  return `<div class="tabs" role="tablist" aria-label="Sections">${tab('channels', 'Channels', 0)}${tab('threads', 'Threads', threads)}</div>`
}

function emptyHtml(title, text, loading = false) {
  const mark = loading ? '<span class="spinner"></span>' : `<span class="empty-mark">${icon('check')}</span>`
  return `<div class="empty-state">${mark}<b>${escapeHtml(title)}</b><span>${escapeHtml(text)}</span></div>`
}

function threadActionsHtml(rootId) {
  const id = escapeHtml(rootId)
  const pinned = isPinned(rootId)
  return `
    <button class="btn icon ${pinned ? 'on' : ''}" data-thread-pin="${id}" data-tip="${pinned ? 'Unpin' : 'Pin to the top'}">${icon('pin')}</button>
    <button class="btn icon" data-thread-unfollow="${id}" data-tip="Stop following: no notifications from this thread on any device">${icon('bellOff')}</button>`
}

function threadRowHtml(t, notFollowing = false) {
  const root = t.root
  const author = state.users[root.userId]
  const where = t.channelType === 'D' || t.channelType === 'G' ? t.channelName : `#${t.channelName}`
  const faces = t.participantIds
    .slice(0, 3)
    .map((id) => avatarHtml(id, state.users[id]?.displayName || state.users[id]?.username || '?', 'xs'))
    .join('')
  const id = escapeHtml(root.id)
  return `
    <article class="card thread-card ${t.unreadReplies ? '' : 'read'}">
      <button class="card-head card-open" data-thread-open="${id}" data-thread-channel="${escapeHtml(t.channelId)}">
        ${t.channelType === 'D' || t.channelType === 'G' ? avatarHtml(root.userId, author?.displayName || '?', 'lg') : `<span class="card-glyph">${t.channelType === 'P' ? '🔒' : '#'}</span>`}
        <span class="card-who"><b>${escapeHtml(plainPreview(root.message).slice(0, 80) || 'Thread')}</b><small>${escapeHtml(where)} · ${escapeHtml(author?.displayName || author?.username || '')} · ${escapeHtml(ago(t.lastReplyAt || root.createAt))}${t.snoozedUntil ? ` · until ${escapeHtml(formatShortWhen(t.snoozedUntil))}` : ''}</small></span>
        ${t.unreadReplies ? `<span class="count">${t.unreadReplies}</span>` : ''}
      </button>
      <div class="card-foot">
        <span class="faces">${faces}<span>${t.replyCount} ${pluralReplies(t.replyCount)}</span></span>
        ${
          notFollowing
            ? `<button class="btn" data-thread-follow="${id}" data-tip="Follow again: replies notify you">${icon('bell')}Follow</button>`
            : threadActionsHtml(root.id)
        }
      </div>
    </article>
  `
}

function renderThreadsTab() {
  if (!state.threads.loaded && !state.threads.loading) setTimeout(() => void loadThreads(), 0)
  const { filter, channelId } = state.threadsView
  // One entry per thread: the unread card from the inbox, or the row from the followed list.
  const entries = new Map()
  for (const t of state.threads.list) entries.set(t.root.id, { rootId: t.root.id, channelId: t.channelId, t, at: t.lastReplyAt })
  for (const item of state.inbox) {
    const e = entries.get(item.rootId) ?? { rootId: item.rootId, channelId: item.channelId }
    entries.set(item.rootId, { ...e, item, at: item.at })
  }
  // A pinned thread I do not follow is not in the list: show it from what the pin saved.
  for (const pin of state.pinnedThreads) {
    if (!entries.has(pin.rootId)) entries.set(pin.rootId, { rootId: pin.rootId, channelId: pin.channelId, t: pinnedRow(pin), at: 0 })
  }
  const all = [...entries.values()].sort((a, b) => (b.at || 0) - (a.at || 0))
  const channels = new Map(all.map((e) => [e.channelId, e.item?.channelName ?? e.t?.channelName ?? '']))
  const shown = all.filter((e) => !channelId || e.channelId === channelId)
  const now = Date.now()
  // A snoozed card is not sent to the panel; the followed list says until when.
  const isSnoozed = (e) => !e.item && (e.t?.snoozedUntil ?? 0) > now
  // Unread: a card from the worker, or unread replies the server reports without one.
  const isUnreadEntry = (e) => Boolean(e.item) || ((e.t?.unreadReplies ?? 0) > 0 && !isSnoozed(e))
  const html = (e) => (e.item ? inboxCardHtml(e.item) : threadRowHtml(e.t))
  const pinOrder = new Map(state.pinnedThreads.map((p, i) => [p.rootId, i]))
  const pinned = shown
    .filter((e) => pinOrder.has(e.rootId) && (filter === 'all' || isUnreadEntry(e)))
    .sort((a, b) => pinOrder.get(a.rootId) - pinOrder.get(b.rootId))
  const rest = shown.filter((e) => !pinOrder.has(e.rootId))
  const unread = rest.filter(isUnreadEntry)
  const snoozed = filter === 'all' ? rest.filter(isSnoozed) : []
  const read = filter === 'all' ? rest.filter((e) => !isUnreadEntry(e) && !isSnoozed(e)) : []
  const off = filter === 'all' ? state.threads.unfollowed.filter((t) => !channelId || t.channelId === channelId) : []
  const unreadCount = all.filter(isUnreadEntry).length
  for (const t of state.threads.unfollowed) if (!channels.has(t.channelId)) channels.set(t.channelId, t.channelName)

  const tools = `
    <div class="thread-tools">
      <div class="seg" role="group" aria-label="Show">
        <button class="${filter === 'all' ? 'on' : ''}" data-thread-filter="all">All</button>
        <button class="${filter === 'unread' ? 'on' : ''}" data-thread-filter="unread">Unread${unreadCount ? ` · ${unreadCount}` : ''}</button>
      </div>
      <select id="thread-channel" class="select" aria-label="Channel">
        <option value="">All channels</option>
        ${[...channels.entries()]
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([id, name]) => `<option value="${escapeHtml(id)}" ${id === channelId ? 'selected' : ''}>${escapeHtml(name)}</option>`)
          .join('')}
      </select>
      <button id="btn-threads-read-all" class="btn icon" data-tip="Mark all threads as read" ${unreadCount ? '' : 'disabled'}>${icon('checkCheck')}</button>
    </div>`

  if (!pinned.length && !unread.length && !snoozed.length && !read.length && !off.length) {
    return `${tools}${emptyHtml(
      !state.threads.loaded ? 'Loading threads…' : filter === 'unread' ? 'No new replies' : 'No threads yet',
      'Replies in threads you started, follow or replied in appear here.',
      !state.threads.loaded
    )}`
  }
  return `
    ${tools}
    ${pinned.length ? `<div class="label">${icon('pin', 'ic-xs')} Pinned</div>${pinned.map(html).join('')}` : ''}
    ${unread.length ? `<div class="label">New replies</div>${unread.map(html).join('')}` : ''}
    ${snoozed.length ? `<div class="label">${icon('alarm', 'ic-xs')} Snoozed</div>${snoozed.map(html).join('')}` : ''}
    ${read.length ? `<div class="label">Read</div>${read.map(html).join('')}` : ''}
    ${off.length ? `<div class="label">${icon('bellOff', 'ic-xs')} Not following</div>${off.map((t) => threadRowHtml(t, true)).join('')}` : ''}
  `
}

function isPinned(rootId) {
  return state.pinnedThreads.some((p) => p.rootId === rootId)
}

/** A Threads tab row made from a pin, for a thread that is not in the followed list. */
function pinnedRow(pin) {
  const ch = state.channels.find((c) => c.id === pin.channelId)
  return {
    root: { id: pin.rootId, userId: pin.userId, message: pin.message, createAt: pin.at },
    channelId: pin.channelId,
    channelName: ch?.displayName ?? '',
    channelType: ch?.type ?? 'O',
    unreadReplies: 0,
    replyCount: pin.replyCount ?? 0,
    lastReplyAt: 0,
    participantIds: [],
  }
}

/** Pins or unpins a thread from any place: Threads tab, inbox card, channel, thread view. */
function togglePin(rootId) {
  if (isPinned(rootId)) {
    state.pinnedThreads = state.pinnedThreads.filter((p) => p.rootId !== rootId)
  } else {
    const root =
      state.thread.posts[rootId] ||
      state.feed.posts[rootId] ||
      state.threads.list.find((t) => t.root.id === rootId)?.root ||
      state.threads.unfollowed.find((t) => t.root.id === rootId)?.root
    const item = state.inbox.find((i) => (i.rootId || i.post.rootId || i.post.id) === rootId)
    const replyCount =
      state.activeThreadRootId === rootId ? state.thread.order.filter((id) => id !== rootId).length : root?.replyCount
    state.pinnedThreads = [
      {
        rootId,
        channelId: root?.channelId ?? item?.channelId ?? '',
        message: String(root?.message ?? item?.post.message ?? '').slice(0, 300),
        userId: root?.userId ?? item?.post.userId ?? '',
        at: root?.createAt ?? Date.now(),
        replyCount: replyCount ?? 0,
      },
      ...state.pinnedThreads,
    ]
  }
  void orca.host.call('storage.set', { key: state.conn.accountPrefix + 'pinnedThreads', value: state.pinnedThreads }).catch(() => undefined)
  render()
}

async function setThreadFollow(rootId, follow) {
  try {
    await request('mm.threadFollow', { rootId, follow })
    if (!follow) state.threads.list = state.threads.list.filter((t) => t.root.id !== rootId)
  } catch (err) {
    state.conn.error = err.message || 'Could not change the thread'
  }
  state.threads.loaded = false
  render()
}

/** The thread was read here or elsewhere: move it to Read without asking the server. */
function markThreadReadLocally(rootId) {
  const t = state.threads.list.find((x) => x.root.id === rootId)
  if (t) t.unreadReplies = 0
}

let threadsReloadTimer = null
/** Reloads the list once for a burst of changes; while the tab is hidden, on its next show. */
function reloadThreadsSoon() {
  if (state.homeTab !== 'threads' || state.activeChannelId) {
    state.threads.loaded = false
    return
  }
  if (threadsReloadTimer) return
  threadsReloadTimer = setTimeout(() => {
    threadsReloadTimer = null
    void loadThreads()
  }, 1_000)
}

async function loadThreads() {
  const view = state
  if (state.threads.loading) return
  state.threads.loading = true
  try {
    const res = await request('mm.threads')
    if (view !== state) return
    Object.assign(state.users, res.users)
    state.threads = { list: res.threads, unfollowed: res.unfollowed ?? [], loaded: true, loading: false }
  } catch {
    view.threads = { ...view.threads, loaded: true, loading: false }
  }
  scheduleRender()
}

function findInboxItem(key) {
  return state.inbox.find((i) => i.key === key) ?? null
}

async function openInboxItem(key) {
  const item = findInboxItem(key)
  if (!item) return
  await openChannel(item.channelId)
  if (item.rootId) await openThread(item.rootId)
}

async function markInboxDone(key) {
  const item = findInboxItem(key)
  if (item) markThreadReadLocally(item.rootId)
  state.inbox = state.inbox.filter((i) => i.key !== key)
  if (state.inboxReply?.key === key) state.inboxReply = null
  render()
  await request('mm.inboxDone', { key }).catch((err) => {
    state.conn.error = err.message || 'Could not mark as done'
    render()
  })
}

async function sendInboxReply(key) {
  const item = findInboxItem(key)
  const text = state.inboxReply?.text?.trim()
  if (!item || !text) return
  try {
    await request('mm.sendPost', {
      channelId: item.channelId,
      message: text,
      rootId: item.rootId || item.post.id,
    })
    state.inboxReply = null
    await markInboxDone(key)
  } catch (err) {
    state.conn.error = err.message || 'Could not send the reply'
    render()
  }
}

function sortChannels(list, sorting) {
  if (sorting === 'alpha') {
    return [...list].sort((a, b) => a.displayName.localeCompare(b.displayName))
  }
  if (sorting === 'recent') {
    return [...list].sort((a, b) => b.lastPostAt - a.lastPostAt)
  }
  return list
}

function sectionHtml(id, title, items, collapsible) {
  if (!items.length) return ''
  const collapsed = collapsible && state.collapsedCats[id]
  const head = collapsible
    ? `<button class="section-label" data-toggle-cat="${escapeHtml(id)}"><span class="chevron">${collapsed ? '▸' : '▾'}</span>${escapeHtml(title)}</button>`
    : `<div class="section-label">${escapeHtml(title)}</div>`
  return `${head}${collapsed ? '' : items.map(channelItemHtml).join('')}`
}

function renderChannelsTab() {
  let listHtml = ''
  const byId = new Map(state.channels.map((c) => [c.id, c]))
  const unread = state.channels.filter((c) => isUnread(c)).sort((a, b) => b.lastPostAt - a.lastPostAt)
  const unreadIds = new Set(unread.map((c) => c.id))
  listHtml += sectionHtml('unread', 'Unread', unread, false)

  if (state.categories.length) {
    // A channel no category lists yet (just joined, a new DM): show it in its default category.
    const listed = new Set(state.categories.flatMap((cat) => cat.channelIds))
    const orphans = state.channels.filter((c) => !listed.has(c.id) && !unreadIds.has(c.id))
    const homeOf = (c) => (c.type === 'D' || c.type === 'G' ? 'direct_messages' : 'channels')
    for (const cat of state.categories) {
      const items = cat.channelIds
        .map((id) => byId.get(id))
        .filter((c) => c && !unreadIds.has(c.id))
      if (cat.type === 'channels' || cat.type === 'direct_messages') items.push(...orphans.filter((c) => homeOf(c) === cat.type))
      const title = cat.type === 'custom' ? cat.displayName : CATEGORY_TITLES[cat.type] || cat.displayName
      listHtml += sectionHtml(cat.id, title, sortChannels(items, cat.sorting), true)
    }
  } else {
    const rest = state.channels.filter((c) => !unreadIds.has(c.id))
    listHtml += sectionHtml('channels', 'Channels', rest.filter((c) => c.type === 'O' || c.type === 'P'), true)
    listHtml += sectionHtml(
      'direct',
      'Direct messages',
      sortChannels(rest.filter((c) => c.type === 'D' || c.type === 'G'), 'recent'),
      true
    )
  }
  return listHtml || '<div class="empty">No channels found</div>'
}

function renderHome() {
  const body =
    state.homeTab === 'threads' ? renderThreadsTab() : renderChannelsTab()
  return `
    <div class="home-tabs">${homeTabsHtml()}</div>
    <div id="channel-scroll" class="scroll home-scroll tab-${state.homeTab}">${body}</div>
  `
}

function thumbStyle(file) {
  if (!file.width || !file.height) return ''
  const scale = Math.min(1, 220 / file.height, 400 / file.width)
  return `style="width:${Math.round(file.width * scale)}px;aspect-ratio:${file.width}/${file.height}"`
}

const VIDEO_EXT = /\.(mp4|m4v|webm|mov|ogv)$/i

function imageType(type) {
  const mime = (type || '').split(';')[0].trim()
  return /^image\/[a-z0-9.+-]+$/i.test(mime) ? mime : 'application/octet-stream'
}

function isImage(f) {
  return f.hasPreviewImage || /^image\//i.test(f.mimeType) || /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(f.name)
}

function isVideo(f) {
  return f.mimeType.startsWith('video/') || VIDEO_EXT.test(f.name)
}

/** 'pdf', 'html' or null: documents that open in Orca's browser or the default app. */
function docKind(f) {
  if (f.mimeType === 'application/pdf' || /\.pdf$/i.test(f.name)) return 'pdf'
  if (f.mimeType === 'text/html' || /\.html?$/i.test(f.name)) return 'html'
  return null
}

function docButtonsHtml(f) {
  const kind = docKind(f)
  if (!kind) return ''
  const attrs = `data-open-att="${escapeHtml(f.id)}" data-file-name="${escapeHtml(f.name)}"`
  const external = kind === 'pdf' ? 'Open in the default PDF app' : 'Open in your default browser'
  if (state.opening === f.id) return '<span class="file-progress"><span class="spinner"></span> Opening…</span>'
  return `
    <button class="btn-ghost-sm" ${attrs} data-target="orca" data-tip="${kind === 'pdf' ? 'View in an Orca browser tab' : 'Open in an Orca browser tab'}">${icon('appWindow')}View</button>
    <button class="icon-btn" ${attrs} data-target="external" data-tip="${external}">${icon('open')}</button>`
}

function renderFiles(post) {
  return (post.files ?? [])
    .map((f) => {
      const thumb = state.mediaCache[f.id]
      let preview = ''
      if (f.hasPreviewImage && thumb !== 'error') {
        preview =
          thumb && thumb.startsWith('data:')
            ? `<img class="file-thumb" ${thumbStyle(f)} src="${thumb}" alt="${escapeHtml(f.name)}" data-view-file="${escapeHtml(f.id)}" data-tip="Open full size" />`
            : `<div class="file-thumb placeholder" ${thumbStyle(f)} data-view-file="${escapeHtml(f.id)}"></div>`
      }
      if (isVideo(f)) {
        preview = `<button class="video-tile" data-view-file="${escapeHtml(f.id)}" data-tip="Play">${icon('play')}<span>${escapeHtml(f.name)}</span></button>`
      }
      if (!preview && isImage(f)) {
        preview = `<button class="btn-ghost-sm" data-view-file="${escapeHtml(f.id)}">View image</button>`
      }
      const kind = docKind(f)
      return `
        ${preview}
        <div class="file-card">
          ${kind ? icon(kind === 'pdf' ? 'fileText' : 'globe', 'file-kind') : ''}
          <span class="file-name" data-tip="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
          <span class="file-size">${formatSize(f.size)}</span>
          ${docButtonsHtml(f)}
          ${fileActionHtml(f)}
        </div>
      `
    })
    .join('')
}

/** Download, progress, Save or retry for one file. */
function fileActionHtml(f) {
  const dl = state.downloads[f.id]
  let action = `<button class="btn-ghost-sm" data-download-file="${escapeHtml(f.id)}" data-file-name="${escapeHtml(f.name)}" data-file-mime="${escapeHtml(f.mimeType)}">Download</button>`
  if (dl?.error) {
    action = `<button class="btn-danger-sm" data-download-file="${escapeHtml(f.id)}" data-file-name="${escapeHtml(f.name)}" data-file-mime="${escapeHtml(f.mimeType)}" data-tip="${escapeHtml(dl.error)}">Failed, retry</button>`
  } else if (dl?.data) {
    action = `<button class="btn-primary btn-sm" data-save-file="${escapeHtml(f.id)}">Save</button>`
  } else if (dl) {
    action = `<span class="file-progress">${Math.round(dl.progress * 100)}%</span>`
  }
  return action
}

// Keep just the displayed image in memory.
function viewerFiles() {
  const posts = state.activeThreadRootId
    ? state.thread.order.map((id) => state.thread.posts[id])
    : [...state.feed.order].reverse().map((id) => state.feed.posts[id])
  return posts.filter(Boolean).flatMap((p) => (p.files ?? []).filter((f) => isImage(f) || isVideo(f)))
}

function openViewer(fileId) {
  const files = viewerFiles()
  const index = Math.max(0, files.findIndex((f) => f.id === fileId))
  if (!files.length) return
  state.viewer = { files, index, zoom: false }
  loadViewerImage()
  render()
}

function releasePreview() {
  if (state.preview?.url?.startsWith('blob:')) URL.revokeObjectURL(state.preview.url)
  state.preview = null
}

function checkImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(url)
    img.onerror = () => reject(new Error('This image could not be displayed'))
    img.src = url
  })
}

async function loadViewerImage() {
  releasePreview()
  const f = state.viewer?.files[state.viewer.index]
  if (!f) return
  if (isVideo(f)) return loadViewerVideo(f)
  const preview = state.preview = { progress: 0 }
  const current = () => state.preview === preview
  const progress = value => {
    preview.progress = value
    scheduleRender()
  }
  // Some servers do not generate a preview. Only fetch the original on an explicit open.
  const kinds = f.hasPreviewImage ? ['preview', undefined] : [undefined]
  for (const kind of kinds) {
    try {
      const { data, mimeType } = await fetchFileBytes(f.id, progress, kind, current)
      if (!current()) return
      const type = imageType(mimeType.startsWith('image/') ? mimeType : f.mimeType)
      const url = URL.createObjectURL(new Blob([data], { type }))
      let src
      try {
        src = await checkImage(url)
      } catch {
        URL.revokeObjectURL(url)
        // Some panel policies allow data: images only.
        if (!current()) return
        src = await checkImage(`data:${type};base64,${bytesToBase64(data)}`)
      }
      if (!current()) {
        if (src === url) URL.revokeObjectURL(url)
        return
      }
      preview.url = src
      scheduleRender()
      return
    } catch (err) {
      if (!current()) return
      if (!kind) {
        preview.error = err.message || 'Could not load the image'
        scheduleRender()
      }
    }
  }
}

// Videos play from a blob: URL built from the downloaded bytes (the panel allows blob: media).
function loadViewerVideo(f) {
  if (state.videoCache[f.id]) return
  state.videoCache[f.id] = { progress: 0 }
  void fetchFileBytes(f.id, (progress) => {
    state.videoCache[f.id] = { progress }
    scheduleRender()
  })
    .then(({ data }) => {
      const type = f.mimeType.startsWith('video/') ? f.mimeType : 'video/mp4'
      state.videoCache[f.id] = URL.createObjectURL(new Blob([data], { type }))
      scheduleRender()
    })
    .catch((err) => {
      state.videoCache[f.id] = { error: err.message || 'Could not load the video' }
      scheduleRender()
    })
}

function closeViewer() {
  releasePreview()
  // Blob URLs hold the whole video in memory; free them with the viewer.
  for (const url of Object.values(state.videoCache)) {
    if (typeof url === 'string') URL.revokeObjectURL(url)
  }
  state.videoCache = {}
  state.viewer = null
  render()
}

function stepViewer(delta) {
  const v = state.viewer
  if (!v || v.files.length < 2) return
  v.index = (v.index + delta + v.files.length) % v.files.length
  v.zoom = false
  loadViewerImage()
  render()
}

function renderViewer() {
  const v = state.viewer
  const f = v.files[v.index]
  const src = state.preview
  const thumb = state.mediaCache[f.id]
  const video = isVideo(f) ? state.videoCache[f.id] : null
  const externalBtn = `<button class="btn-ghost-sm" data-open-att="${escapeHtml(f.id)}" data-file-name="${escapeHtml(f.name)}" data-target="external">${icon('open')}Open in the default app</button>`
  let body
  if (isVideo(f)) {
    if (typeof video === 'string') {
      body = `<video class="viewer-video" id="viewer-video" src="${video}" controls autoplay playsinline></video>`
    } else if (video?.error) {
      body = `<div class="viewer-msg">${escapeHtml(video.error)}<br>${externalBtn}</div>`
    } else {
      body = `<div class="viewer-msg"><span class="spinner"></span> Loading video… ${Math.round((video?.progress ?? 0) * 100)}%</div>`
    }
  } else if (src?.url) {
    body = `<img class="viewer-img ${v.zoom ? 'zoom' : ''}" id="viewer-img" src="${src.url}" alt="${escapeHtml(f.name)}" data-tip="${v.zoom ? 'Fit to window' : 'Actual size'}" />`
  } else if (src?.error) {
    body = `<div class="viewer-msg">${escapeHtml(src.error)}</div>`
  } else {
    // The blurry thumbnail stands in while the preview loads.
    body = thumb?.startsWith?.('data:')
      ? `<img class="viewer-img loading" src="${thumb}" alt="" /><span class="spinner viewer-spin"></span>`
      : `<div class="viewer-msg"><span class="spinner"></span> Loading image… ${Math.round((src?.progress ?? 0) * 100)}%</div>`
  }
  const many = v.files.length > 1
  return `
    <div class="viewer" id="viewer-bg">
      <div class="viewer-bar">
        <span class="viewer-name" data-tip="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
        ${many ? `<span class="viewer-count">${v.index + 1} / ${v.files.length}</span>` : ''}
        <span class="viewer-size">${formatSize(f.size)}</span>
        ${fileActionHtml(f)}
        <button id="btn-viewer-close" class="icon-btn" data-tip="Close" data-tip-key="Esc">${icon('x')}</button>
      </div>
      <div class="viewer-stage ${v.zoom ? 'zoom' : ''}" id="viewer-stage">${body}</div>
      ${
        many
          ? `<button id="btn-viewer-prev" class="viewer-nav prev" data-tip="Previous" data-tip-key="←">${icon('chevronLeft')}</button>
             <button id="btn-viewer-next" class="viewer-nav next" data-tip="Next" data-tip-key="→">${icon('chevronRight')}</button>`
          : ''
      }
    </div>
  `
}

function renderReactions(post) {
  const reactions = post.reactions ?? []
  if (!reactions.length) return ''
  const meId = state.conn.me?.id
  const groups = new Map()
  for (const r of reactions) {
    const g = groups.get(r.emojiName) ?? { count: 0, mine: false, users: [] }
    g.count += 1
    g.mine ||= r.userId === meId
    g.users.push(state.users[r.userId]?.displayName || state.users[r.userId]?.username || '…')
    groups.set(r.emojiName, g)
  }
  const chips = [...groups.entries()]
    .map(
      ([name, g]) =>
        `<button class="reaction ${g.mine ? 'mine' : ''}" data-react="${escapeHtml(name)}" data-react-post="${escapeHtml(post.id)}" data-tip="${escapeHtml(g.users.join(', '))} · :${escapeHtml(name)}:">${emojiFor(name) ?? `:${escapeHtml(name)}:`} <span>${g.count}</span></button>`
    )
    .join('')
  return `<div class="reactions">${chips}</div>`
}

function renderPostActions(post, options) {
  const isMine = state.conn.me?.id === post.userId
  const canThread = !options.inThread && !post.rootId
  const picker =
    state.reactPickerPostId === post.id
      ? `<div class="react-picker">${QUICK_REACTIONS.map(
          (name) =>
            `<button class="icon-btn" data-react="${name}" data-react-post="${escapeHtml(post.id)}" data-tip=":${name}:">${emojiFor(name)}</button>`
        ).join('')}</div>`
      : ''
  return `
    <div class="post-actions ${picker || state.deleteArmedPostId === post.id ? 'open' : ''}">
      ${picker}
      <button class="icon-btn" data-react-picker="${escapeHtml(post.id)}" data-tip="Add reaction">${icon('smilePlus')}</button>
      ${canThread ? `<button class="icon-btn" data-open-thread="${escapeHtml(post.id)}" data-tip="Reply in thread">${icon('reply')}</button>` : ''}
      <button class="icon-btn" data-start-task="${escapeHtml(post.rootId || post.id)}" data-tip="Start an agent on this thread">${icon('bot')}</button>
      <button class="icon-btn" data-linear-from="${escapeHtml(post.rootId || post.id)}" data-linear-channel="${escapeHtml(post.channelId)}" data-tip="Create Create issues thread">${icon('listTodo')}</button>
      <button class="icon-btn ${isPinned(post.rootId || post.id) ? 'on' : ''}" data-thread-pin="${escapeHtml(post.rootId || post.id)}" data-tip="${isPinned(post.rootId || post.id) ? 'Unpin the thread' : 'Pin the thread to the Threads tab'}">${icon('pin')}</button>
      ${isMine ? `<button class="icon-btn" data-edit-post="${escapeHtml(post.id)}" data-tip="Edit" data-tip-key="↑">${icon('pencil')}</button>` : ''}
      ${
        isMine
          ? state.deleteArmedPostId === post.id
            ? `<button class="btn-danger-sm armed" data-del-post="${escapeHtml(post.id)}" data-tip="The message is deleted for everyone">${icon('trash')}Delete?</button>`
            : `<button class="icon-btn danger" data-del-post="${escapeHtml(post.id)}" data-tip="Delete">${icon('trash')}</button>`
          : ''
      }
    </div>
  `
}

function renderPostCard(post, prevPost, options = {}) {
  const author = state.users[post.userId]
  const authorName = author ? author.displayName : 'User'
  const compact =
    !options.forceHeader &&
    prevPost &&
    prevPost.userId === post.userId &&
    post.createAt - prevPost.createAt < 5 * 60 * 1000

  const isEditing = state.editingPostId === post.id
  const filesHtml = renderFiles(post)
  const threadLink =
    !options.inThread && !post.rootId && post.replyCount > 0
      ? `<button class="thread-link" data-open-thread="${escapeHtml(post.id)}">${icon('message')}${post.replyCount} ${pluralReplies(post.replyCount)}${icon('chevronRight')}</button>`
      : ''

  return `
    <div class="post ${compact ? 'compact' : ''}" data-post-id="${escapeHtml(post.id)}">
      <div class="post-gutter">
        ${compact ? `<span class="post-time-hover" data-tip="${escapeHtml(formatFullDate(post.createAt))}">${formatTime(post.createAt)}</span>` : avatarHtml(post.userId, authorName)}
      </div>
      <div class="post-main">
        ${
          compact
            ? ''
            : `<div class="post-head">
                 <span class="post-author">${escapeHtml(authorName)}</span>
                 <span class="post-time" data-tip="${escapeHtml(formatFullDate(post.createAt))}">${formatTime(post.createAt)}</span>
               </div>`
        }
        ${
          isEditing
            ? `<div class="edit-box">
                 <textarea id="edit-textarea" class="textarea" rows="3">${escapeHtml(state.editDraft)}</textarea>
                 <div class="edit-row">
                   <button class="btn-primary btn-sm" data-save-edit="${escapeHtml(post.id)}">Save</button>
                   <button class="btn-secondary btn-sm" id="btn-cancel-edit">Cancel</button>
                 </div>
               </div>`
            : `<div class="post-body">${postBodyHtml(post)}${post.editAt > 0 ? ' <span class="post-edited">(edited)</span>' : ''}</div>`
        }
        ${filesHtml ? `<div class="post-files">${filesHtml}</div>` : ''}
        ${renderReactions(post)}
        ${threadLink}
      </div>
      ${isEditing ? '' : renderPostActions(post, options)}
    </div>
  `
}

function pluralReplies(n) {
  return n === 1 ? 'reply' : 'replies'
}

function renderPostList(posts, options = {}) {
  const meId = state.conn.me?.id
  let html = ''
  let prevDay = null
  let groupPrev = null
  let newLineShown = false
  for (const post of posts) {
    const day = dayKey(post.createAt)
    if (day !== prevDay) {
      html += `<div class="date-sep"><span>${escapeHtml(formatDay(post.createAt))}</span></div>`
      prevDay = day
      groupPrev = null
    }
    if (options.newSince && !newLineShown && post.createAt > options.newSince && post.userId !== meId) {
      const newCount = posts.filter((p) => p.createAt > options.newSince && p.userId !== meId).length
      html += `<div id="new-line" class="new-line"><span>New messages${newCount >= 5 ? ` · <button class="new-line-summary" id="btn-summary-inline">${icon('sparkles')}summarize ${newCount}</button>` : ''}</span></div>`
      newLineShown = true
      groupPrev = null
    }
    if (isSystemPost(post)) {
      html += `<div class="post-system">${renderMarkdown(post.message)}</div>`
      groupPrev = null
      continue
    }
    html += renderPostCard(post, groupPrev, options)
    groupPrev = post
  }
  return html
}

function renderComposer(rootId) {
  const key = rootId ? `thread:${rootId}` : `ch:${state.activeChannelId}`
  const draft = state.drafts[key] ?? ''
  const typing = state.typingByChannel[state.activeChannelId]
  // Typing in a thread shows in that thread's composer only, and channel typing in the channel's.
  const typingText =
    typing && Date.now() - typing.at < 3500 && (typing.parentId || '') === (rootId || '')
      ? `${typing.displayName} is typing…`
      : ''
  const attachments = (state.attachments[key] ?? [])
    .map((a) => {
      const st = a.error
        ? `<span class="att-error" data-tip="${escapeHtml(a.error)}">failed</span>`
        : a.fileId
          ? '<span class="att-ok">✓</span>'
          : `<span class="att-progress">${Math.round(a.progress * 100)}%</span>`
      return `<span class="att"><span class="att-name">${escapeHtml(a.name)}</span>${st}<button class="icon-btn" data-remove-att="${escapeHtml(a.localId)}" data-tip="Remove">${icon('x')}</button></span>`
    })
    .join('')
  const acHtml = state.ac
    ? `<div class="ac-list">${state.ac.items
        .map(
          (item, i) =>
            `<button class="ac-item ${i === state.ac.index ? 'active' : ''}" data-ac-index="${i}">${item.bot ? botAvatar(item.bot.name, item.bot) : item.userId ? avatarHtml(item.userId, item.label.slice(1), 'sm') : ''}<span class="ac-label">${escapeHtml(item.label)}</span>${item.sub ? `<span class="ac-sub">${escapeHtml(item.sub)}</span>` : ''}</button>`
        )
        .join('')}</div>`
    : ''

  return `
    <div class="typing-line">${escapeHtml(typingText)}</div>
    <div class="composer" id="composer">
      ${acHtml}
      ${attachments ? `<div class="attachments">${attachments}</div>` : ''}
      <textarea id="composer-input" class="textarea" placeholder="${rootId ? 'Reply in thread…' : 'Write a message… (Enter to send, ↑ to edit the last one)'}">${escapeHtml(draft)}</textarea>
      <div class="composer-row">
        <div class="composer-tools">
          <button id="btn-attach" class="icon-btn" data-tip="Attach a file · or paste a screenshot" data-tip-key="⌘V">${icon('paperclip')}</button>
          <input id="file-input" type="file" multiple hidden />
          <button id="btn-ctx-menu" class="btn-ghost-sm" data-tip="Insert branch, diff, terminal output or agent status">${icon('plus')}Orca${icon('chevronDown', 'ic-xs')}</button>
          ${renderCtxMenu()}
        </div>
        <button id="btn-send" class="btn-primary btn-sm">Send</button>
      </div>
    </div>
  `
}

function renderCtxMenu() {
  if (!state.ctxMenu) return ''
  const terminals = state.ctxMenu.terminals ?? []
  const item = (kind, label, extra = '') =>
    `<button class="menu-item" data-ctx="${kind}" ${extra}>${escapeHtml(label)}</button>`
  return `
    <div class="ctx-menu">
      ${item('branch', 'Branch and worktree')}
      ${item('diffstat', 'git diff --stat')}
      ${item('diff', 'git diff')}
      ${item('agents', 'Agent status')}
      ${terminals.length ? '<div class="menu-label">Terminal output (40 lines)</div>' : ''}
      ${terminals.map((t) => item('terminal', t.title || t.id, `data-terminal-id="${escapeHtml(t.id)}"`)).join('')}
    </div>
  `
}

async function insertContext(kind, terminalId) {
  state.ctxMenu = null
  render()
  try {
    const res = await request('mm.context', { kind, ...(terminalId ? { terminalId } : {}) })
    const key = draftKey()
    const draft = state.drafts[key] ?? ''
    const block = res.text.includes('\n')
    const sep = draft && !draft.endsWith('\n') ? (block ? '\n' : ' ') : ''
    state.drafts[key] = `${draft}${sep}${res.text}${block ? '\n' : ' '}`
    saveDraftsSoon()
    pendingFocus = 'composer-input'
  } catch (err) {
    state.conn.error = err.message || 'Could not get the context'
  }
  render()
}

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

// A git-friendly worktree name from the first words of a message.
function slugFrom(text) {
  const slug = String(text)
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[а-яё]/g, (ch) => TRANSLIT[ch] ?? '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
    .join('-')
    .slice(0, 40)
    .replace(/-+$/, '')
  return slug || 'mm-task'
}

async function openTaskModal(rootId) {
  const root = findPost(rootId)
  state.task = { rootId, loading: true, error: '', name: slugFrom(root?.message ?? ''), extra: '' }
  render()
  try {
    const opts = await request('mm.taskOptions')
    Object.assign(state.task, {
      loading: false,
      projects: opts.projects,
      agents: opts.agents,
      projectId: opts.currentProjectId ?? opts.projects[0]?.id ?? '',
      agent: opts.agents[0],
    })
  } catch (err) {
    state.task.loading = false
    state.task.error = err.message || 'Could not get Orca projects'
  }
  render()
}

async function submitTask() {
  const t = state.task
  if (!t || !t.projectId || t.submitting) return
  t.submitting = true
  t.error = ''
  render()
  try {
    const project = t.projects.find((p) => p.id === t.projectId)
    await request('mm.startTask', {
      rootId: t.rootId,
      projectId: t.projectId,
      hostId: project?.hostId ?? null,
      agent: t.agent,
      name: t.name,
      extra: t.extra,
    })
    state.task = null
  } catch (err) {
    t.submitting = false
    t.error = err.message || 'Could not create the worktree'
  }
  render()
}

function renderFeed() {
  const topPosts = [...state.feed.order]
    .reverse()
    .map((id) => state.feed.posts[id])
    .filter((p) => p && !p.rootId)

  let listHtml = renderPostList(topPosts, { newSince: state.feed.newSince })
  if (!listHtml) {
    listHtml = `<div class="empty">${state.feed.loading ? 'Loading messages…' : 'No messages yet'}</div>`
  }

  return `
    <div id="msg-scroll" class="scroll msg-scroll">
      ${
        state.feed.prevPostId
          ? `<div class="history-hint">${state.feed.loading ? 'Loading…' : 'Scroll up for history'}</div>`
          : topPosts.length
            ? '<div class="history-hint">Start of the channel</div>'
            : ''
      }
      <div class="feed-list">${listHtml}</div>
    </div>
    ${renderComposer(null)}
  `
}

function renderThread() {
  const rootId = state.activeThreadRootId
  const rootPost = state.thread.posts[rootId] || state.feed.posts[rootId]
  const replies = state.thread.order
    .map((id) => state.thread.posts[id])
    .filter((p) => p && p.id !== rootId)
    .sort((a, b) => a.createAt - b.createAt)

  const repliesHtml =
    state.thread.loading && !replies.length
      ? '<div class="empty">Loading replies…</div>'
      : renderPostList(replies, { inThread: true }) || '<div class="empty">No replies yet</div>'

  return `
    <div id="msg-scroll" class="scroll msg-scroll">
      <div class="feed-list">
        ${
          rootPost
            ? `<div class="thread-root">
                 ${renderPostCard(rootPost, null, { inThread: true, forceHeader: true })}
                 <div class="card-actions thread-actions">
                   <button class="btn" id="btn-summary" data-tip="Summarize this thread">${icon('sparkles')}Summary</button>
                   <button class="btn" data-linear-from="${escapeHtml(rootId)}" data-linear-channel="${escapeHtml(rootPost.channelId)}" data-tip="Create Create issues thread">${icon('listTodo')}Issues</button>
                   <button class="btn" data-start-task="${escapeHtml(rootId)}" data-tip="Start an agent on this thread">${icon('bot')}Agent</button>
                   <button class="btn ${isPinned(rootId) ? 'on' : ''}" data-thread-pin="${escapeHtml(rootId)}" data-tip="${isPinned(rootId) ? 'Unpin from the Threads tab' : 'Pin to the top of the Threads tab'}">${icon('pin')}${isPinned(rootId) ? 'Pinned' : 'Pin'}</button>
                 </div>
               </div>`
            : ''
        }
        ${replies.length ? `<div class="thread-count">${replies.length} ${pluralReplies(replies.length)}</div>` : ''}
        ${repliesHtml}
      </div>
    </div>
    ${renderComposer(rootId)}
  `
}

const LINEAR_PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent']

/** Picks the Linear member whose name matches a chat name, username or first name. */
function matchMember(hints, members) {
  const norm = (v) => String(v).toLowerCase().replace(/[^a-z0-9а-яё]/g, '')
  for (const hint of hints || []) {
    const tokens = [norm(hint), ...String(hint).toLowerCase().split(/[\s._-]+/).map(norm)].filter((t) => t.length >= 3)
    const found = members.find((m) => {
      const name = norm(m.name)
      return name.length >= 3 && tokens.some((t) => name === t || name.startsWith(t) || t.startsWith(name))
    })
    if (found) return found.id
  }
  return ''
}

async function openLinearModal(src) {
  const li = state.linear = {
    src, loading: true, error: '', teams: [], team: '', members: [], issues: [],
    postBack: Boolean(src.rootId), created: null, tracker: 'linear', repo: '', published: [],
  }
  render()
  try {
    const draft = await request('mm.linearDraft', JSON.parse(JSON.stringify(src)), { timeoutMs: 120000 })
    if (state.linear !== li) return
    li.count = draft.count
    li.issues = draft.issues.map((d) => ({ ...d, selected: true, assigneeId: '' }))
  } catch (err) {
    li.error = err.message || 'Could not draft issues'
  }
  li.loading = false
  render()
  if (!li.issues.length) return
  try {
    const teams = await request('mm.linearTeams', { channelId: src.channelId })
    if (state.linear !== li) return
    li.teams = teams.teams
    if (teams.defaultTeam) await changeLinearTeam(teams.defaultTeam)
    else li.tracker = 'github'
  } catch {
    li.tracker = 'github'
  }
  li.teamsLoaded = true
  render()
}

async function changeLinearTeam(team) {
  const li = state.linear
  li.team = team
  try {
    const result = await request('mm.linearMembers', { team })
    if (li.team !== team) return
    li.members = result.members
  } catch (err) {
    if (li.team !== team) return
    li.members = []
  }
  for (const issue of li.issues) issue.assigneeId = matchMember(issue.assigneeHints, li.members)
  render()
}

async function createLinearIssues() {
  const li = state.linear
  const chosen = li.issues.filter((i) => i.selected && i.title.trim())
  if (!chosen.length || li.creating) return
  li.creating = true
  li.error = ''
  render()
  try {
    if (li.tracker === 'github') {
      const repo = li.repo.trim()
      for (const issue of chosen) {
        const result = await request('mm.githubCreate', {
          repo, title: issue.title.trim(), description: issue.description,
        }, { timeoutMs: 40000 })
        li.published.push(result)
        li.issues = li.issues.filter((item) => item !== issue)
      }
      li.created = li.published
    } else {
      const res = await request(
        'mm.linearCreate',
        {
          channelId: li.src.channelId,
          ...(li.src.rootId ? { rootId: li.src.rootId } : {}),
          team: li.team,
          postBack: li.postBack && Boolean(li.src.rootId),
          issues: chosen.map((i) => ({
            title: i.title.trim(),
            description: i.description,
            priority: i.priority,
            ...(i.assigneeId ? { assigneeId: i.assigneeId } : {}),
            ...(i.dueDate ? { dueDate: i.dueDate } : {}),
          })),
        },
        { timeoutMs: 120000 }
      )
      li.created = [...li.published, ...res.created]
    }
  } catch (err) {
    li.error = err.message || 'Could not create the issues'
  }
  li.creating = false
  render()
}

function renderLinearModal() {
  const li = state.linear
  let body
  if (li.loading) {
    body = '<div class="summary-loading"><span class="spinner"></span>Reading the discussion and drafting issues…</div>'
  } else if (li.created) {
    body = `
      <div class="li-created">
        ${li.created
          .map((c) => `<a href="#" data-ext-url="${escapeHtml(c.url)}"><b>${escapeHtml(c.identifier)}</b> ${escapeHtml(c.title)}</a>${c.assignee ? ` <span class="muted">→ ${escapeHtml(c.assignee)}</span>` : ''}`)
          .join('<br>')}
      </div>
      <button id="btn-close-modal" class="btn-secondary">Close</button>`
  } else if (!li.issues.length) {
    body = li.error ? '' : '<div class="empty">No action items found in this discussion.</div>'
  } else {
    const github = li.tracker === 'github'
    const memberOptions = (selected) =>
      `<option value="">Unassigned</option>${li.members
        .map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === selected ? 'selected' : ''}>${escapeHtml(m.name)}</option>`)
        .join('')}`
    const issues = li.issues
      .map(
        (i, n) => `
        <div class="li-issue ${i.selected ? '' : 'off'}">
          <div class="li-row">
            <input type="checkbox" data-li-field="selected" data-li-index="${n}" ${i.selected ? 'checked' : ''} />
            <input class="input li-title" data-li-field="title" data-li-index="${n}" value="${escapeHtml(i.title)}" />
          </div>
          <textarea class="textarea li-desc" rows="3" data-li-field="description" data-li-index="${n}">${escapeHtml(i.description)}</textarea>
          ${github ? '' : `<div class="li-row li-meta">
            <select class="select" data-li-field="assigneeId" data-li-index="${n}" data-tip="Assignee">${memberOptions(i.assigneeId)}</select>
            <select class="select" data-li-field="priority" data-li-index="${n}" data-tip="Priority">${LINEAR_PRIORITIES.map(
              (p) => `<option value="${p}" ${p === i.priority ? 'selected' : ''}>${p === 'none' ? 'No priority' : p[0].toUpperCase() + p.slice(1)}</option>`
            ).join('')}</select>
            <input type="date" class="input" data-li-field="dueDate" data-li-index="${n}" value="${escapeHtml(i.dueDate)}" data-tip="Due date" />
          </div>`}
        </div>`
      )
      .join('')
    const chosen = li.issues.filter((i) => i.selected).length
    body = `
      ${li.published.map((c) => `<a href="#" data-ext-url="${escapeHtml(c.url)}">Created ${escapeHtml(c.identifier)}</a>`).join('<br>')}
      <fieldset style="border:0;padding:0;min-width:0;margin:0;display:grid;gap:10px" ${li.creating ? 'disabled' : ''}>
      <div class="field">
        <label for="li-tracker">Create in</label>
        <select id="li-tracker" class="select">
          <option value="linear" ${github ? '' : 'selected'}>Linear</option>
          <option value="github" ${github ? 'selected' : ''}>GitHub Issues</option>
        </select>
      </div>
      ${github ? `<div class="field">
        <label for="li-repo">GitHub repository</label>
        <input class="input" id="li-repo" value="${escapeHtml(li.repo)}" placeholder="owner/repo" />
        <span class="field-hint">Uses your active gh account on github.com. Review titles and descriptions for private information before publishing.</span>
      </div>` : !li.teams.length ? (li.teamsLoaded ? 'Connect Linear in Orca or select GitHub Issues.' : 'Loading teams…') : `
      <div class="field">
        <label for="li-team">Team</label>
        <select id="li-team" class="select">${li.teams
          .map((t) => `<option value="${escapeHtml(t.key)}" ${t.key === li.team ? 'selected' : ''}>${escapeHtml(t.key)} · ${escapeHtml(t.name)}</option>`)
          .join('')}</select>
      </div>`}
      ${issues}
      ${!github && li.src.rootId ? `<label class="check-row"><input id="li-postback" type="checkbox" ${li.postBack ? 'checked' : ''} /><span>Post the links to the thread</span></label>` : ''}
      <button id="btn-li-create" class="btn-primary" ${!chosen || li.creating || (!github && !li.team) ? 'disabled' : ''}>${li.creating ? 'Creating…' : `Create ${chosen} ${chosen === 1 ? 'issue' : 'issues'} in ${github ? 'GitHub' : escapeHtml(li.team)}`}</button>
      </fieldset>`
  }
  return `
    <div class="modal-backdrop" id="modal-close-bg">
      <div class="modal linear-modal">
        <div class="modal-head">
          <span>📋 Create issues${li.count ? ` · from ${li.count} ${li.count === 1 ? 'message' : 'messages'}` : ''}</span>
          <button id="btn-close-modal" class="icon-btn" data-tip="Close" data-tip-key="Esc">${icon('x')}</button>
        </div>
        <div class="modal-body">
          ${li.error ? `<div class="error-box">${escapeHtml(li.error)}</div>` : ''}
          ${body}
        </div>
      </div>
    </div>
  `
}

function renderTaskModal() {
  const t = state.task
  const body = t.loading
    ? '<div class="empty">Loading projects…</div>'
    : `
      <div class="field">
        <label for="task-project">Project</label>
        <select id="task-project" class="select">${(t.projects ?? [])
          .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === t.projectId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)
          .join('')}</select>
      </div>
      <div class="field">
        <label for="task-agent">Agent</label>
        <select id="task-agent" class="select">${(t.agents ?? [])
          .map((a) => `<option value="${escapeHtml(a)}" ${a === t.agent ? 'selected' : ''}>${escapeHtml(a)}</option>`)
          .join('')}</select>
      </div>
      <div class="field">
        <label for="task-name">Worktree name</label>
        <input id="task-name" class="input" value="${escapeHtml(t.name)}" placeholder="fix-login-bug" />
      </div>
      <div class="field">
        <label for="task-extra">Additional instructions for the agent</label>
        <textarea id="task-extra" class="textarea" rows="3" placeholder="Optional">${escapeHtml(t.extra)}</textarea>
        <span class="field-hint">Review the thread first. The agent receives all messages and the thread link. Orca creates a branch, starts the agent and opens the worktree. When the agent finishes, it answers in this thread with the PR. A Linear issue linked in the thread is attached to the worktree and gets a comment.</span>
      </div>
      <button id="btn-task-submit" class="btn-primary" ${t.submitting || !t.projectId ? 'disabled' : ''}>${t.submitting ? 'Creating…' : 'Create worktree and start'}</button>
    `
  return `
    <div class="modal-backdrop" id="modal-close-bg">
      <div class="modal">
        <div class="modal-head">
          <span>Task for an agent</span>
          <button id="btn-close-modal" class="icon-btn" data-tip="Close" data-tip-key="Esc">${icon('x')}</button>
        </div>
        <div class="modal-body">
          ${t.error ? `<div class="error-box">${escapeHtml(t.error)}</div>` : ''}
          ${body}
        </div>
      </div>
    </div>
  `
}

let switcherSeq = 0

function openSwitcher(mode = 'open') {
  state.switcher = { mode, query: '', index: 0, people: [], messages: [], searching: false }
  pendingFocus = 'switcher-input'
  render()
}

function switcherItems() {
  const sw = state.switcher
  const q = sw.query.trim().toLowerCase()
  const channels = state.channels
    .filter((c) => !q || c.displayName.toLowerCase().includes(q) || c.name.toLowerCase().includes(q))
    .sort((a, b) => Number(isUnread(b)) - Number(isUnread(a)) || b.lastPostAt - a.lastPostAt)
    .slice(0, q ? 6 : 8)
    .map((c) => ({ kind: 'channel', id: c.id, channel: c }))
  const dmUsers = new Set(state.channels.map((c) => c.dmUserId).filter(Boolean))
  const people = sw.people
    .filter((u) => !dmUsers.has(u.id))
    .slice(0, 4)
    .map((u) => ({ kind: 'person', id: u.id, user: u }))
  if (sw.mode === 'call') return [...channels, ...people]
  const messages = sw.messages.map((p) => ({ kind: 'message', id: p.id, post: p }))
  return [...channels, ...people, ...messages]
}

function updateSwitcherQuery(value) {
  const sw = state.switcher
  sw.query = value
  sw.index = 0
  const seq = ++switcherSeq
  const q = value.trim()
  sw.people = []
  sw.messages = []
  sw.searching = q.length >= 3 && sw.mode !== 'call'
  render()
  if (!q) return
  setTimeout(async () => {
    if (seq !== switcherSeq) return
    const [people, found] = await Promise.all([
      request('mm.users', { query: q }).catch(() => ({ users: [] })),
      q.length >= 3 && state.switcher?.mode !== 'call' ? request('mm.search', { terms: q }).catch(() => ({ posts: [], users: {} })) : { posts: [], users: {} },
    ])
    if (seq !== switcherSeq || !state.switcher) return
    Object.assign(state.users, found.users)
    state.switcher.people = people.users
    state.switcher.messages = found.posts
    state.switcher.searching = false
    render()
  }, 250)
}

async function activateSwitcherItem(item) {
  if (!item) return
  const mode = state.switcher?.mode
  state.switcher = null
  if (mode === 'call') {
    let channelId = item.id
    if (item.kind === 'person') {
      const res = await request('mm.openDm', { userId: item.id })
      if (!state.channels.some((c) => c.id === res.channel.id)) state.channels.unshift(res.channel)
      channelId = res.channel.id
    }
    await openChannel(channelId)
    await startCall(channelId)
    return
  }
  if (item.kind === 'channel') {
    await openChannel(item.id)
  } else if (item.kind === 'person') {
    const res = await request('mm.openDm', { userId: item.id })
    if (!state.channels.some((c) => c.id === res.channel.id)) state.channels.unshift(res.channel)
    await openChannel(res.channel.id)
  } else {
    await openChannel(item.post.channelId)
    await openThread(item.post.rootId || item.post.id)
  }
}

function highlightTerms(html, query) {
  const words = searchStems(query).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\p{L}\\d]*')
  if (!words.length) return html
  // Highlight only in text between tags.
  return html.replace(/>([^<]+)</g, (m, text) => `>${text.replace(new RegExp(`(${words.join('|')})`, 'giu'), '<mark>$1</mark>')}<`)
}

// A ~200 character window of the text around the first matching word.
// Word stems for matching inflected forms ("иконки" also finds "иконок", "иконку").
function searchStems(query) {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .map((w) => (w.length > 5 ? w.slice(0, w.length - 2) : w))
}

function snippetAround(text, query, size = 200) {
  const words = searchStems(query)
  const lower = text.toLowerCase()
  const at = words.map((w) => lower.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0
  const start = Math.max(0, at - Math.floor(size / 3))
  return `${start > 0 ? '…' : ''}${text.slice(start, start + size)}${start + size < text.length ? '…' : ''}`
}

function renderSwitcher() {
  const sw = state.switcher
  const items = switcherItems()
  let lastKind = null
  const titles = { channel: 'Channels and DMs', person: 'People', message: 'Messages' }
  const rows = items
    .map((item, i) => {
      const head = item.kind !== lastKind ? `<div class="sw-label">${titles[item.kind]}</div>` : ''
      lastKind = item.kind
      const active = i === sw.index ? 'active' : ''
      if (item.kind === 'channel') {
        const c = item.channel
        const icon = c.type === 'D' && c.dmUserId ? avatarHtml(c.dmUserId, c.displayName, 'sm') : `<span class="channel-prefix">${channelPrefix(c)}</span>`
        const badge = c.mentionCount > 0 ? `<span class="badge mention">${c.mentionCount}</span>` : c.unreadCount > 0 && !c.muted ? `<span class="badge">${c.unreadCount}</span>` : ''
        return `${head}<button class="sw-item ${active}" data-sw-index="${i}">${icon}<span class="sw-main">${escapeHtml(c.displayName)}</span>${badge}</button>`
      }
      if (item.kind === 'person') {
        const u = item.user
        return `${head}<button class="sw-item ${active}" data-sw-index="${i}">${avatarHtml(u.id, u.displayName, 'sm')}<span class="sw-main">${escapeHtml(u.displayName)}</span><span class="sw-sub">@${escapeHtml(u.username)}</span></button>`
      }
      const p = item.post
      const author = state.users[p.userId]
      const where = `${p.channelType === 'D' || p.channelType === 'G' ? '' : '#'}${p.channelName}`
      return `${head}<button class="sw-item sw-message ${active}" data-sw-index="${i}">
          <span class="sw-msg-head">${avatarHtml(p.userId, author?.displayName || '?', 'sm')}<span class="sw-main">${escapeHtml(author?.displayName || author?.username || '')}</span><span class="sw-sub">${escapeHtml(where)} · ${escapeHtml(formatShortWhen(p.createAt))}</span></span>
          <span class="sw-msg-body">${highlightTerms(`<span>${escapeHtml(snippetAround(plainPreview(p.message), sw.query))}</span>`, sw.query)}</span>
        </button>`
    })
    .join('')
  return `
    <div class="modal-backdrop switcher-backdrop" id="modal-close-bg">
      <div class="modal switcher">
        ${sw.mode === 'call' ? `<div class="sw-label">${icon('phone')} Start a call</div>` : ''}
        <input id="switcher-input" class="input" placeholder="${sw.mode === 'call' ? 'Person or channel to call…' : 'Channel, person or message text…'}" value="${escapeHtml(sw.query)}" autocomplete="off" />
        <div class="sw-list">
          ${rows || (sw.searching ? '' : '<div class="empty">Nothing found</div>')}
          ${sw.searching ? '<div class="sw-label">Searching messages…</div>' : ''}
        </div>
        <div class="sw-hint">${sw.mode === 'call' ? '↑↓ select · Enter call · Esc close' : '↑↓ select · Enter open · Esc close · Cmd+K'}</div>
      </div>
    </div>
  `
}

const LOG_OUTCOME = {
  shown: ['Shown', 'ok'],
  held: ['Held', 'held'],
  skipped: ['Not shown', 'skip'],
  failed: ['Failed', 'bad'],
  event: ['Connection', 'event'],
}

/** What happened to each message: shown, held by focus, skipped (with the reason) or failed. */
function notifyLogHtml() {
  const rows = state.notifyLog
    .slice(0, 60)
    .map((e, i) => {
      const [label, cls] = LOG_OUTCOME[e.outcome] ?? [e.outcome, 'event']
      const open = e.channelId ? `data-notify-open="${i}" data-tip="Open the message"` : ''
      return `
        <${e.channelId ? 'button' : 'div'} class="nlog-row" ${open}>
          <span class="nlog-time">${escapeHtml(formatTime(e.at))}</span>
          <span class="nlog-badge ${cls}">${label}</span>
          <span class="nlog-main">
            <span class="nlog-title">${escapeHtml(e.title)}</span>
            <span class="nlog-text">${escapeHtml(e.text)}</span>
            ${e.reason ? `<span class="nlog-reason">${escapeHtml(e.reason)}</span>` : ''}
          </span>
        </${e.channelId ? 'button' : 'div'}>`
    })
    .join('')
  return `
    <div class="field">
      <label>Notification log</label>
      <span class="field-hint">DMs, mentions and thread replies: shown, held or not shown, and why. Also connection drops.</span>
      <div class="nlog">${rows || '<div class="empty">Nothing yet</div>'}</div>
    </div>`
}

const projectUrl = 'https://github.com/HasPetLTD/orca-mattermost'
const mattermostInstall = 'https://docs.mattermost.com/deployment-guide/server/deploy-containers'
function helpLink(url, label) {
  return `<a href="#" data-ext-url="${escapeHtml(url)}">${escapeHtml(label)}</a>`
}

function renderSetup() {
  const { checking, result, failed } = state.setup
  const badge = (ready, label) =>
    `<span class="setup-badge${ready ? ' ready' : ''}">${escapeHtml(label)}</span>`
  const check = (key, good, bad = 'Unavailable') =>
    result ? badge(result[key], result[key] ? good : bad) : badge(false, checking ? 'Checking…' : 'Not checked')
  const row = (name, status, body) => `<section><div class="setup-label"><strong>${name}</strong>${status}</div>${body}</section>`
  const { status, callsGateway, serverUrl, me } = state.conn
  const account = { online: 'Connected', logged_out: 'Signed out', connecting: 'Connecting',
    reconnecting: 'Reconnecting', auth_required: 'Sign in again' }
  return `<div class="modal-backdrop" id="modal-close-bg">
    <div class="modal setup" role="dialog" aria-modal="true" aria-labelledby="setup-title">
      <div class="modal-head"><span id="setup-title">Setup &amp; Help</span>
        <button id="btn-close-setup" class="icon-btn" data-tip="Close" data-tip-key="Esc">${icon('x')}</button>
      </div>
      <div class="modal-body">
        ${row('Mattermost', badge(status === 'online', account[status] || 'Offline'), `
          ${me && serverUrl?.startsWith('https://') ? helpLink(serverUrl, serverUrl) :
            'Use your team’s HTTPS address without the team or channel path. Browser-only SSO is unsupported.'}
          <div>${helpLink('https://mattermost.com/', 'Mattermost')} · ${helpLink('https://docs.mattermost.com/end-user-guide/collaborate/access-your-workspace.html', 'Find your URL')} · ${helpLink(mattermostInstall, 'Host your own server')}</div>`)}
        <div>Only Mattermost is required for chat. Check CLI sign-ins, Linear teams, Orca projects and your configured gateway. No messages are sent.</div>
        <button class="btn-primary" id="btn-check-setup" ${checking ? 'disabled' : ''}>${checking ? 'Checking…' : 'Check integrations'}</button>
        ${failed ? '<div role="alert">Checks could not finish. Try again.</div>' : ''}
        <div class="setup-list" aria-live="polite">
          ${row('Claude Code', check('claude', 'Signed in'), `${helpLink('https://code.claude.com/docs/en/setup', 'Install Claude Code')} and run <code>claude auth login</code> for summaries and issue drafts.`)}
          ${row('GitHub', check('github', 'Signed in'), `${helpLink('https://cli.github.com/', 'Install GitHub CLI')} and run <code>gh auth login</code>. Choose a repository where you can create issues.`)}
          ${row('Linear', check('linear', 'Teams found', 'No teams found'), `Connect a ${helpLink('https://linear.app/settings/api', 'Linear API key')} through standard input with <code>orca linear connect</code>. ${helpLink(projectUrl + '#integrations', 'Instructions')}`)}
          ${row('Orca agents', check('project', 'Git project found', 'No Git project'), `Open a Git project and set up your preferred agent in ${helpLink('https://orca.dev/docs', 'Orca')}. The check only looks for projects.`)}
          ${row('Video calls', callsGateway ? check('gateway', 'Gateway online', 'Health unknown') : badge(false, 'Disabled'), `${helpLink(projectUrl + '/blob/main/docs/calls.md', 'Deploy LiveKit and the calls gateway')}. In Orca plugin settings, pair the exact Mattermost URL with a gateway you trust with your session token. Restart the plugin. The check requires <code>/healthz</code>.`)}
        </div>
        <div class="setup-links">${helpLink(projectUrl + '#readme', 'Documentation')} ${helpLink(projectUrl, 'GitHub')} ${helpLink(projectUrl + '/issues/new?template=bug.md', 'Report a bug')}</div>
        <small>Remove credentials and private messages before sharing logs.</small>
      </div>
    </div>
  </div>`
}

function closeSetup() {
  state.setup = null
  pendingFocus = 'btn-setup'
  render()
}

async function openBots() {
  const view = { loading: true, bots: [], routes: [], aliases: {}, error: '', saving: false }
  state.botSettings = view
  render()
  try {
    Object.assign(view, await request('mm.botOptions', undefined, { timeoutMs: 35000 }))
    if (state.botSettings !== view) return
    cacheBots(view.bots, view.routes)
    view.routes = view.routes.filter(r => view.bots.some(b => b.id === r.id && b.name === r.name))
    for (const route of view.routes) view.aliases[route.id] = (route.aliases || []).join(', ')
  } catch {
    view.error = 'Could not load local bots. Check orca bot list and try again.'
  } finally {
    view.loading = false
    if (state.botSettings === view) render()
  }
}

function closeBots() {
  state.botSettings = null
  pendingFocus = 'btn-bots'
  render()
}

function renderBotSettings(view) {
  const example = view.bots.find(b => !b.paused)?.name || 'bot'
  const rows = view.bots.map(bot => {
    const selected = view.routes.find(r => r.id === bot.id && r.name === bot.name)
    const options = [['off', 'Off'], ['all', 'All channels and DMs'], ...state.channels.map(c => [c.id, channelPrefix(c) + ' ' + c.displayName])]
    if (selected?.channelId && !options.some(([id]) => id === selected.channelId)) {
      options.push([selected.channelId, 'Saved channel outside this list'])
    }
    const current = selected && !selected.disabled ? selected.channelId || 'all' : 'off'
    return `<section class="field bot-route">
      <strong class="bot-name">${botAvatar(bot.name, bot)}@${escapeHtml(bot.name)}${bot.paused ? ' · Paused' : ''}</strong>
      <select class="select" aria-label="Where @${escapeHtml(bot.name)} can answer" data-bot-id="${escapeHtml(bot.id)}" ${view.saving ? 'disabled' : ''}>
        ${options.map(([id, label]) => `<option value="${escapeHtml(id)}" ${id === current ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
      </select>
      <label for="aliases-${escapeHtml(bot.id)}">Aliases · optional</label>
      <input id="aliases-${escapeHtml(bot.id)}" class="input" data-aliases="${escapeHtml(bot.id)}"
        placeholder="helper, помощник" spellcheck="false" autocomplete="off"
        value="${escapeHtml(view.aliases[bot.id] || '')}" ${view.saving ? 'disabled' : ''}>
      <small>Separate names with commas. The original name still works.</small>
    </section>`
  }).join('')
  return `<div class="modal-backdrop" id="modal-close-bg">
    <div class="modal setup" role="dialog" aria-modal="true" aria-labelledby="bots-title">
      <div class="modal-head"><span id="bots-title">Orca bots</span>
        <button id="btn-close-bots" class="icon-btn" data-tip="Close">${icon('x')}</button>
      </div>
      <div class="modal-body">
        <section>Start your own message in any Mattermost client with<br>
          <code>@${escapeHtml(example)} What changed today?</code></section>
        Your later replies and quotes in that thread go to the same bot automatically, even after Orca restarts.
        Send <code>stop</code> or <code>стоп</code> to end the conversation.
        Bots receive the original post and up to 10 earlier replies, including alerts, links and file names. They can search this conversation once for more context.
        <strong>Bots can use their connected tools. Everyone in the conversation can see the answer posted from your account.</strong>
        ${view.loading ? 'Loading bots…' : rows || (view.error ? '' : 'No local bots found. Create a bot in Orca first.')}
        ${view.error ? `<div role="alert">${escapeHtml(view.error)}</div>` : ''}
        ${rows ? `<button class="btn-primary" id="btn-save-bots" ${view.saving ? 'disabled' : ''}>${view.saving ? 'Saving…' : 'Save bot settings'}</button>` : ''}
        ${!view.loading && !view.saving ? '<button class="btn-secondary" id="btn-disable-bots">Turn off all bot mentions</button>' : ''}
        ${!view.loading && !view.saving ? '<button class="btn-secondary" id="btn-reload-bots">Refresh list</button>' : ''}
      </div>
    </div>
  </div>`
}

function renderModals() {
  if (state.botSettings) return renderBotSettings(state.botSettings)
  if (state.setup) return renderSetup()
  if (state.viewer) return renderViewer()
  if (state.switcher) return renderSwitcher()
  if (state.task) return renderTaskModal()
  if (state.linear) return renderLinearModal()
  if (state.showSettings) {
    return `
      <div class="modal-backdrop" id="modal-close-bg">
        <div class="modal">
          <div class="modal-head">
            <span>Mattermost settings</span>
            <button id="btn-close-modal" class="icon-btn" data-tip="Close" data-tip-key="Esc">${icon('x')}</button>
          </div>
          <div class="modal-body">
            <div class="field">
              <label>User</label>
              <div>${escapeHtml(state.conn.me?.displayName || '')} (@${escapeHtml(state.conn.me?.username || '')})</div>
            </div>
            <div class="field">
              <label>Server</label>
              <div>${escapeHtml(state.conn.serverUrl)}</div>
              <button id="btn-bots" class="btn-secondary btn-sm">${icon('bot')}Orca bots</button>
              <button id="btn-setup" class="btn-secondary btn-sm">Setup &amp; Help</button>
              <button id="btn-refresh" class="btn-secondary btn-sm">${icon('refresh')}Reload channels</button>
            </div>
            <div class="field">
              <label for="sel-notify">Desktop notifications</label>
              <select id="sel-notify" class="select">
                <option value="server" ${state.conn.notifyMode === 'server' ? 'selected' : ''}>As in my Mattermost profile</option>
                <option value="mentions" ${state.conn.notifyMode === 'mentions' ? 'selected' : ''}>DMs, @mentions and my threads</option>
                <option value="all" ${state.conn.notifyMode === 'all' ? 'selected' : ''}>All messages</option>
                <option value="mute" ${state.conn.notifyMode === 'mute' ? 'selected' : ''}>Off</option>
              </select>
              <span class="field-hint">Channels muted in Mattermost send no notifications.</span>
              <button id="btn-test-notify" class="btn-secondary btn-sm" ${state.notifyTest === 'wait' ? 'disabled' : ''}>Test notification (in 5 s)</button>
              ${state.notifyTest && state.notifyTest !== 'wait' ? `<span class="field-hint">${escapeHtml(state.notifyTest)}</span>` : ''}
            </div>
            ${notifyLogHtml()}
            <div class="field">
              <label for="sel-reports">Orca agent reports</label>
              <select id="sel-reports" class="select">
                <option value="off" ${state.orca.agentReports === 'off' ? 'selected' : ''}>Off</option>
                <option value="dm" ${state.orca.agentReports === 'dm' ? 'selected' : ''}>To my direct messages</option>
                <option value="bound" ${state.orca.agentReports === 'bound' ? 'selected' : ''}>To the bound channel, else to my DMs</option>
              </select>
              <span class="field-hint">A message when an agent worked longer than 30 seconds and finished.</span>
            </div>
            <label class="check-row">
              <input id="chk-focus-auto" type="checkbox" ${state.conn.focus?.auto ? 'checked' : ''} />
              <span>Auto-focus while Orca agents work</span>
            </label>
            <button id="btn-logout" class="btn-secondary" style="color:var(--danger)">Sign out</button>
          </div>
        </div>
      </div>
    `
  }

  if (state.showNewDm) {
    const items = state.dmUsers
      .map(
        (u) => `
          <button class="channel-item" data-dm-user="${escapeHtml(u.id)}">
            <span class="channel-name-wrap">
              ${avatarHtml(u.id, u.displayName, 'sm')}
              <span class="channel-name">${escapeHtml(u.displayName)} (@${escapeHtml(u.username)})</span>
            </span>
          </button>
        `
      )
      .join('')
    return `
      <div class="modal-backdrop" id="modal-close-bg">
        <div class="modal">
          <div class="modal-head">
            <span>New direct message</span>
            <button id="btn-close-modal" class="icon-btn" data-tip="Close" data-tip-key="Esc">${icon('x')}</button>
          </div>
          <div class="modal-body">
            <input id="dm-search" class="input" type="search" placeholder="Name or username…" value="${escapeHtml(state.dmQuery)}" />
            <div class="dm-list">
              ${items || '<div class="empty">No users found</div>'}
            </div>
          </div>
        </div>
      </div>
    `
  }

  return ''
}

// Minimal DOM patcher: update the live tree to match fresh HTML, keyed by id and data ids,
// so hover, text selection, focus and loaded images survive a render.
function morphKey(node) {
  if (node.nodeType !== 1) return null
  return (
    node.id ||
    node.getAttribute('data-post-id') ||
    node.getAttribute('data-channel-id') ||
    node.getAttribute('data-inbox-key') ||
    null
  )
}

function morphNode(from, to) {
  if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) {
    from.replaceWith(to)
    return
  }
  if (from.nodeType !== 1) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue
    return
  }
  for (const { name } of [...from.attributes]) {
    if (!to.hasAttribute(name)) from.removeAttribute(name)
  }
  for (const { name, value } of [...to.attributes]) {
    if (from.getAttribute(name) !== value) from.setAttribute(name, value)
  }
  if (from.tagName === 'TEXTAREA') {
    if (from.value !== to.value) from.value = to.value
    return
  }
  if (from.tagName === 'INPUT') {
    const want = to.getAttribute('value') ?? ''
    if (from.type !== 'file' && from.value !== want) from.value = want
    return
  }
  const wantSelect = from.tagName === 'SELECT' ? to.querySelector('option[selected]')?.value : null
  morphChildren(from, to)
  if (wantSelect != null && from.value !== wantSelect) from.value = wantSelect
}

function morphChildren(from, to) {
  const keyed = new Map()
  for (const child of from.childNodes) {
    const key = morphKey(child)
    if (key) keyed.set(key, child)
  }
  let cursor = from.firstChild
  for (const next of [...to.childNodes]) {
    const key = morphKey(next)
    let match = null
    if (key) {
      match = keyed.get(key) ?? null
      keyed.delete(key)
    } else if (cursor && !morphKey(cursor) && cursor.nodeName === next.nodeName) {
      match = cursor
    }
    if (!match) {
      from.insertBefore(next, cursor)
      continue
    }
    if (match === cursor) cursor = cursor.nextSibling
    else from.insertBefore(match, cursor)
    morphNode(match, next)
  }
  while (cursor) {
    const after = cursor.nextSibling
    cursor.remove()
    cursor = after
  }
}

function fetchCallInfo(force = false) {
  const now = Date.now()
  const invites = [...shownCalls].filter((i) => {
    const e = callInfo[i]
    return e !== 'loading' && (force || !e || now - e.at > CALL_REFRESH_MS)
  })
  shownCalls.clear()
  if (!invites.length) return
  for (const i of invites) if (!callInfo[i]) callInfo[i] = 'loading'
  void request('mm.callInfo', { invites })
    .then((res) => {
      for (const i of invites) callInfo[i] = { at: Date.now(), info: res.info[i] ?? null }
      scheduleRender()
    })
    .catch(() => {
      for (const i of invites) callInfo[i] = { at: Date.now(), info: null }
    })
}

// Keep "who is in the call" fresh while call cards are on screen.
setInterval(() => {
  if (document.visibilityState === 'visible' && Object.keys(callInfo).length) scheduleRender()
}, CALL_REFRESH_MS)

// ---- Ringing (Slack style). The worker decides; the panel shows it and plays the tones.


const OUTGOING_TEXT = {
  ringing: (names) => `Calling ${names}…`,
  joined: (names) => `${names} joined`,
  declined: (names) => `${names} declined`,
  missed: () => 'No answer',
  cancelled: () => 'Call cancelled',
}

function renderCallOverlay() {
  const call = state.call.incoming
  if (!call) return ''
  return `
    <div class="call-overlay" role="dialog" aria-label="Incoming call">
      <div class="call-ov-card">
        <div class="call-ov-avatar">${avatarHtml(call.fromUserId, call.fromName, 'xl')}</div>
        <div class="call-ov-name">${escapeHtml(call.fromName)}</div>
        <div class="call-ov-sub">${call.groupName ? `is calling ${escapeHtml(call.groupName)}…` : 'is calling you…'}</div>
        <div class="call-ov-actions">
          <span class="call-ov-action"><button id="btn-call-decline" class="call-round decline" aria-label="Decline">${icon('phoneOff')}</button>Decline</span>
          <span class="call-ov-action"><button id="btn-call-accept" class="call-round accept" aria-label="Accept">${icon('phone')}</button>Accept</span>
        </div>
      </div>
    </div>`
}

/** The outgoing call strip, or "call in progress" for the open channel (a huddle bar). */
function renderCallBar() {
  const out = state.call.outgoing
  if (out) {
    const names = out.ring.map((r) => r.name).join(', ')
    const declined = out.ring.filter((r) => out.declined.includes(r.userId)).map((r) => r.name).join(', ')
    const text = OUTGOING_TEXT[out.state](out.state === 'declined' ? declined : names)
    return `
      <div class="call-bar ${out.state}">
        <span class="faces">${out.ring.slice(0, 3).map((r) => avatarHtml(r.userId, r.name, 'md')).join('')}</span>
        <span class="call-bar-text">${escapeHtml(text)}</span>
        ${
          out.state === 'ringing'
            ? `<button id="btn-call-cancel" class="call-pill decline">${icon('phoneOff')}Cancel</button>`
            : `<button id="btn-call-dismiss" class="icon-btn" data-tip="Hide">${icon('x')}</button>`
        }
      </div>`
  }
  const live = liveCallInChannel()
  if (!live) return ''
  const names = live.people.map((p) => p.name).join(', ')
  return `
    <div class="call-bar live">
      <span class="call-dot"></span>
      <span class="call-bar-text">Call in progress · ${escapeHtml(names)}</span>
      <button class="call-pill accept" data-join-call="${escapeHtml(live.url)}">${icon('phone')}Join</button>
    </div>`
}

/** The newest call in the open channel that has people in it now. */
function liveCallInChannel() {
  if (!state.activeChannelId || state.activeThreadRootId || !state.feed?.posts) return null
  const posts = Object.values(state.feed.posts).sort((a, b) => b.createAt - a.createAt)
  for (const post of posts) {
    const m = matchCallLink(post.message || '')
    if (!m) continue
    const entry = callInfo[m[1]]
    const people = entry && entry !== 'loading' ? entry.info?.participants ?? [] : []
    if (people.length) return { url: m[0], people }
  }
  return null
}

// Tones with Web Audio, no files: a ring for an incoming call, a ringback while calling.
let audioCtx = null
let toneTimer = null
let toneKind = null

function beep(freqs, ms, gain) {
  try {
    audioCtx ??= new AudioContext()
    void audioCtx.resume()
    const g = audioCtx.createGain()
    g.gain.value = gain
    g.connect(audioCtx.destination)
    for (const f of freqs) {
      const o = audioCtx.createOscillator()
      o.frequency.value = f
      o.connect(g)
      o.start()
      o.stop(audioCtx.currentTime + ms / 1000)
    }
  } catch {
    // No audio in this panel: the notification and the overlay still show.
  }
}

function updateCallTones() {
  const kind = state.call.incoming ? 'ring' : state.call.outgoing?.state === 'ringing' ? 'ringback' : null
  if (kind === toneKind) return
  toneKind = kind
  clearInterval(toneTimer)
  toneTimer = null
  if (!kind) return
  const play = () =>
    kind === 'ring'
      ? (beep([880, 1320], 300, 0.08), setTimeout(() => beep([880, 1320], 300, 0.08), 450))
      : beep([440, 480], 1200, 0.04)
  play()
  toneTimer = setInterval(play, kind === 'ring' ? 2500 : 4000)
}

function setCallState(next) {
  state.call = next
  updateCallTones()
  render()
}

orca.plugin.on('mm.callState', setCallState)
void request('mm.callState').then(setCallState).catch(() => undefined)

/** Creates a call, posts its link in the channel (or thread) and opens it in the browser. */
async function startCall(channelId, rootId = '') {
  const ch = state.channels.find((c) => c.id === channelId)
  if (!ch || state.startingCall) return
  state.startingCall = true
  render()
  try {
    const title = `${channelPrefix(ch)} ${ch.displayName}`
    const { url } = await request('mm.startCall', { channelId, title, rootId }, { timeoutMs: 30000 })
    await orca.shell?.openExternal(joinCallUrl(url))
  } catch (err) {
    state.conn.error = err.message || 'Could not start the call'
  }
  state.startingCall = false
  render()
}

function joinCallUrl(url) {
  const me = state.conn.me
  const name = me ? me.displayName || me.username : ''
  return name ? `${url}#name=${encodeURIComponent(name)}` : url
}

function fetchGithubInfo() {
  const urls = [...pendingGithub].filter((u) => !state.ghInfo[u])
  pendingGithub.clear()
  if (!urls.length) return
  for (const u of urls) state.ghInfo[u] = 'loading'
  void request('mm.githubInfo', { urls })
    .then((res) => {
      for (const u of urls) state.ghInfo[u] = res.info[u] ?? 'none'
      scheduleRender()
    })
    .catch(() => {
      for (const u of urls) state.ghInfo[u] = 'none'
    })
}

function fetchLinearInfo() {
  const ids = [...pendingLinear].filter((id) => !state.linearInfo[id])
  pendingLinear.clear()
  if (!ids.length) return
  for (const id of ids) state.linearInfo[id] = 'loading'
  void request('mm.linearInfo', { ids: ids.slice(0, 15) })
    .then((res) => {
      for (const id of ids) state.linearInfo[id] = res.info[id] ?? 'none'
      scheduleRender()
    })
    .catch(() => {
      for (const id of ids) state.linearInfo[id] = 'none'
    })
}

function currentViewKey() {
  if (!state.conn.me) return 'login'
  if (state.activeThreadRootId) return `thread:${state.activeThreadRootId}`
  if (state.activeChannelId) return `ch:${state.activeChannelId}`
  return 'channels'
}

function render() {
  const activeElId = document.activeElement?.id
  const selStart = document.activeElement?.selectionStart
  const selEnd = document.activeElement?.selectionEnd

  // Keep the reader's place: stick to the bottom, or keep the distance from the bottom
  // so content added above (older history, late images) does not move the view.
  const viewKey = currentViewKey()
  const sameView = viewKey === lastViewKey
  if (!sameView) { acSeq++; state.ac = null }
  const oldMsg = document.getElementById('msg-scroll')
  let fromBottom = null
  if (oldMsg && sameView) {
    const gap = oldMsg.scrollHeight - oldMsg.scrollTop - oldMsg.clientHeight
    fromBottom = gap < 40 ? 0 : gap
  }
  const oldList = document.getElementById('channel-scroll')
  const listTop = oldList && sameView ? oldList.scrollTop : 0

  let bodyHtml = ''
  if (!state.conn.me) {
    bodyHtml = renderLogin()
  } else if (state.activeThreadRootId) {
    bodyHtml = renderThread()
  } else if (state.activeChannelId) {
    bodyHtml = renderFeed()
  } else {
    bodyHtml = renderHome()
  }

  const tpl = document.createElement('template')
  tpl.innerHTML = `${renderTopbar()}${renderCallBar()}${bodyHtml}${renderModals()}${renderCallOverlay()}`
  if (state.setup || state.botSettings) {
    for (const node of tpl.content.children) {
      if (node.id !== 'modal-close-bg') node.setAttribute('inert', '')
    }
  }
  // Icon-only controls get their tooltip text as the accessible name.
  for (const el of tpl.content.querySelectorAll('[data-tip]:not([aria-label])')) {
    if (!el.textContent.trim()) el.setAttribute('aria-label', el.dataset.tip)
  }
  morphChildren(appEl, tpl.content)
  if (pendingGithub.size) fetchGithubInfo()
  fetchCallInfo()
  if (pendingLinear.size) fetchLinearInfo()

  const msg = document.getElementById('msg-scroll')
  if (msg) {
    const line = pendingScroll === 'new-line' ? document.getElementById('new-line') : null
    if (line) {
      msg.scrollTop = Math.max(0, line.offsetTop - msg.offsetTop - 40)
    } else if (pendingScroll || fromBottom === null || fromBottom === 0) {
      msg.scrollTop = msg.scrollHeight
    } else {
      msg.scrollTop = msg.scrollHeight - msg.clientHeight - fromBottom
    }
    pendingScroll = null
    // A short feed has no scrollbar, so no scroll event asks for older history.
    if (
      viewKey.startsWith('ch:') &&
      state.feed.prevPostId &&
      !state.feed.loading &&
      msg.scrollHeight <= msg.clientHeight + 150
    ) {
      setTimeout(() => void loadOlderPosts(), 0)
    }
  }
  const list = document.getElementById('channel-scroll')
  if (list) list.scrollTop = listTop
  lastViewKey = viewKey

  if (activeElId) {
    const restored = document.getElementById(activeElId)
    if (restored && typeof restored.focus === 'function') {
      restored.focus({ preventScroll: true })
      if (typeof selStart === 'number' && typeof restored.setSelectionRange === 'function') {
        try {
          restored.setSelectionRange(selStart, selEnd ?? selStart)
        } catch {
          // ignore non-text inputs
        }
      }
    }
  }

  if (pendingFocus) {
    const el = document.getElementById(pendingFocus)
    if (el) {
      el.focus({ preventScroll: true })
      const pos = pendingCaret ?? el.value?.length ?? 0
      try {
        el.setSelectionRange(pos, pos)
      } catch {
        // ignore non-text inputs
      }
    }
    pendingFocus = null
    pendingCaret = null
  }
}

function saveCollapsedCats() {
  void orca.host
    .call('storage.set', { key: state.conn.accountPrefix + 'collapsedCats', value: state.collapsedCats })
    .catch(() => undefined)
}

appEl.addEventListener('click', async (ev) => {
  const target = ev.target.closest(
    '[id], [data-channel-id], [data-open-thread], [data-ext-url], [data-edit-post], [data-del-post], [data-save-edit], [data-download-file], [data-save-file], [data-dm-user], [data-react], [data-react-picker], [data-toggle-cat], [data-ac-index], [data-remove-att], [data-ctx], [data-start-task], [data-inbox-reply], [data-inbox-open], [data-inbox-done], [data-inbox-send], [data-sw-index], [data-file-path], [data-snooze-menu], [data-snooze], [data-channel-menu], [data-ch-action], [data-linear-from], [data-view-file], [data-open-att], [data-notify-open], [data-home-tab], [data-thread-open], [data-thread-filter], [data-thread-pin], [data-thread-unfollow], [data-thread-follow], [data-join-call], [data-copy-call]'
  )
  if (!target) {
    if (state.reactPickerPostId || state.ctxMenu || state.snoozeMenu || state.channelMenu) {
      state.reactPickerPostId = null
      state.ctxMenu = null
      state.snoozeMenu = null
      state.channelMenu = null
      render()
    }
    return
  }

  if (target.dataset.filePath) {
    ev.preventDefault()
    const res = await request('mm.openFile', { path: target.dataset.filePath }).catch((err) => ({ opened: false, reason: err.message }))
    if (!res.opened) {
      state.conn.error = res.reason || 'Could not open the file'
      render()
    }
    return
  }

  if (target.dataset.joinCall) {
    await orca.shell?.openExternal(joinCallUrl(target.dataset.joinCall)).catch(() => undefined)
    return
  }
  if (target.dataset.copyCall) {
    await navigator.clipboard.writeText(target.dataset.copyCall).catch(() => undefined)
    return
  }

  if (target.dataset.extUrl) {
    ev.preventDefault()
    // Attachment titles can carry links supplied by third-party integrations.
    if (/^https?:\/\//i.test(target.dataset.extUrl)) {
      await orca.shell?.openExternal(target.dataset.extUrl).catch(() => undefined)
    }
    return
  }

  if (target.dataset.homeTab) {
    state.homeTab = target.dataset.homeTab
    render()
    if (state.homeTab === 'threads') void loadThreads()
    return
  }

  if (target.dataset.threadFilter) {
    state.threadsView.filter = target.dataset.threadFilter
    render()
    return
  }

  if (target.dataset.threadPin) {
    togglePin(target.dataset.threadPin)
    return
  }

  if (target.dataset.threadUnfollow) {
    await setThreadFollow(target.dataset.threadUnfollow, false)
    return
  }

  if (target.dataset.threadFollow) {
    await setThreadFollow(target.dataset.threadFollow, true)
    return
  }

  if (target.dataset.threadOpen) {
    await openChannel(target.dataset.threadChannel)
    await openThread(target.dataset.threadOpen)
    return
  }

  if (target.dataset.toggleCat) {
    const id = target.dataset.toggleCat
    state.collapsedCats[id] = !state.collapsedCats[id]
    saveCollapsedCats()
    render()
    return
  }

  if (target.dataset.channelId) {
    await openChannel(target.dataset.channelId)
    return
  }

  if (target.dataset.react) {
    await toggleReaction(target.dataset.reactPost, target.dataset.react)
    return
  }

  if (target.dataset.reactPicker) {
    const pid = target.dataset.reactPicker
    state.reactPickerPostId = state.reactPickerPostId === pid ? null : pid
    render()
    return
  }

  if (target.dataset.openThread) {
    await openThread(target.dataset.openThread)
    return
  }

  if (target.dataset.editPost) {
    const pid = target.dataset.editPost
    const p = findPost(pid)
    if (p) {
      state.editingPostId = pid
      state.editDraft = p.message
      render()
    }
    return
  }

  if (target.dataset.saveEdit) {
    await saveEdit(target.dataset.saveEdit)
    return
  }

  if (target.dataset.openAtt) {
    const { openAtt, fileName, target: where } = target.dataset
    state.opening = openAtt
    render()
    try {
      await request('mm.openAttachment', { fileId: openAtt, name: fileName, target: where }, { timeoutMs: 120000 })
    } catch (err) {
      state.conn.error = err.message || 'Could not open the file'
    }
    state.opening = null
    render()
    return
  }
  if (target.dataset.viewFile) {
    openViewer(target.dataset.viewFile)
    return
  }
  if (target.dataset.linearFrom) {
    await openLinearModal({ channelId: target.dataset.linearChannel, rootId: target.dataset.linearFrom })
    return
  }
  if (target.dataset.channelMenu) {
    ev.preventDefault()
    const channelId = target.dataset.channelMenu
    state.channelMenu = state.channelMenu?.channelId === channelId ? null : { channelId, leaveArmed: false }
    render()
    return
  }
  if (target.dataset.chAction) {
    const { chAction, chId, catId } = target.dataset
    if (chAction === 'new-category') {
      state.channelMenu = { channelId: chId, leaveArmed: false, newCategory: true }
      pendingFocus = 'new-cat-input'
      render()
      return
    }
    if (chAction === 'call') {
      state.channelMenu = null
      await openChannel(chId)
      await startCall(chId)
      return
    }
    if (chAction === 'leave' && !state.channelMenu?.leaveArmed) {
      state.channelMenu = { channelId: chId, leaveArmed: true }
      render()
      return
    }
    await runChannelAction(chId, chAction, catId)
    return
  }
  if (target.closest('#channel-menu')) return
  if (state.channelMenu) {
    state.channelMenu = null
    render()
    if (target.dataset.channelId) return
  }

  if (target.dataset.snoozeMenu) {
    state.snoozeMenu = state.snoozeMenu === target.dataset.snoozeMenu ? null : target.dataset.snoozeMenu
    render()
    return
  }
  if (target.dataset.snooze) {
    let until = Date.now() + Number(target.dataset.snoozeFor)
    if (target.dataset.snoozeFor === 'tomorrow') {
      const d = new Date()
      d.setDate(d.getDate() + 1)
      d.setHours(9, 0, 0, 0)
      until = d.getTime()
    }
    const key = target.dataset.snooze
    state.snoozeMenu = null
    state.inbox = state.inbox.filter((i) => i.key !== key)
    const rootId = key.replace(/^thread:/, '')
    const t = state.threads.list.find((x) => x.root.id === rootId)
    if (t) t.snoozedUntil = until
    render()
    await request('mm.inboxSnooze', { key, until }).catch(() => undefined)
    return
  }

  if (target.dataset.swIndex) {
    await activateSwitcherItem(switcherItems()[Number(target.dataset.swIndex)])
    return
  }

  if (target.dataset.inboxReply) {
    state.inboxReply = { key: target.dataset.inboxReply, text: '' }
    pendingFocus = 'inbox-reply-input'
    render()
    return
  }
  if (target.dataset.inboxSend) {
    await sendInboxReply(target.dataset.inboxSend)
    return
  }
  if (target.dataset.inboxOpen) {
    await openInboxItem(target.dataset.inboxOpen)
    return
  }
  if (target.dataset.notifyOpen) {
    const entry = state.notifyLog[Number(target.dataset.notifyOpen)]
    if (!entry?.channelId) return
    state.showSettings = false
    await openChannel(entry.channelId)
    if (entry.rootId) await openThread(entry.rootId)
    render()
    return
  }
  if (target.dataset.inboxDone) {
    await markInboxDone(target.dataset.inboxDone)
    return
  }

  if (target.dataset.ctx) {
    await insertContext(target.dataset.ctx, target.dataset.terminalId)
    return
  }

  if (target.dataset.startTask) {
    await openTaskModal(target.dataset.startTask)
    return
  }

  if (target.dataset.acIndex) {
    applyAutocomplete(Number(target.dataset.acIndex))
    return
  }

  if (target.dataset.removeAtt) {
    const key = draftKey()
    state.attachments[key] = (state.attachments[key] ?? []).filter((a) => a.localId !== target.dataset.removeAtt)
    render()
    return
  }

  if (target.dataset.delPost) {
    const pid = target.dataset.delPost
    // First click arms the button, the second deletes: a stray click must not lose a message.
    if (state.deleteArmedPostId !== pid) {
      state.deleteArmedPostId = pid
      render()
      setTimeout(() => {
        if (state.deleteArmedPostId === pid) {
          state.deleteArmedPostId = null
          scheduleRender()
        }
      }, 4000)
      return
    }
    state.deleteArmedPostId = null
    try {
      await request('mm.deletePost', { postId: pid })
      delete state.feed.posts[pid]
      state.feed.order = state.feed.order.filter((id) => id !== pid)
      delete state.thread.posts[pid]
      state.thread.order = state.thread.order.filter((id) => id !== pid)
    } catch (err) {
      state.conn.error = err.message || 'Could not delete the message'
    }
    render()
    return
  }

  if (target.dataset.downloadFile) {
    await downloadFile(
      target.dataset.downloadFile,
      target.dataset.fileName || 'file',
      target.dataset.fileMime || 'application/octet-stream'
    )
    return
  }

  if (target.dataset.saveFile) {
    await saveDownload(target.dataset.saveFile)
    return
  }

  if (target.dataset.dmUser) {
    const userId = target.dataset.dmUser
    state.showNewDm = false
    const res = await request('mm.openDm', { userId })
    if (!state.channels.some((c) => c.id === res.channel.id)) {
      state.channels.unshift(res.channel)
    }
    await openChannel(res.channel.id)
    return
  }

  switch (target.id) {
    case 'btn-threads-read-all':
      await request('mm.threadsReadAll').catch((err) => {
        state.conn.error = err.message || 'Could not mark threads as read'
      })
      state.threads.loaded = false
      render()
      break
    case 'btn-back-feed':
      state.activeThreadRootId = null
      syncViewing()
      render()
      break
    case 'btn-back-channels':
      state.activeChannelId = null
      state.activeThreadRootId = null
      syncViewing()
      render()
      break
    case 'btn-dismiss-error':
      state.conn.error = null
      render()
      break
    case 'btn-refresh':
      await loadTeamsAndChannels(true)
      if (state.activeChannelId) await openChannel(state.activeChannelId)
      render()
      break
    case 'btn-call': {
      const ch = activeChannel()
      if (ch) await startCall(ch.id, state.activeThreadRootId || '')
      break
    }
    case 'btn-call-picker':
      openSwitcher('call')
      break
    case 'btn-call-accept': {
      const { url } = await request('mm.callAnswer')
      if (url) await orca.shell?.openExternal(joinCallUrl(url))
      break
    }
    case 'btn-call-decline':
      await request('mm.callDecline').catch(() => undefined)
      break
    case 'btn-call-cancel':
      await request('mm.callCancel').catch(() => undefined)
      break
    case 'btn-call-dismiss':
      await request('mm.callDismiss').catch(() => undefined)
      break
    case 'btn-focus':
    case 'btn-focus-off':
      state.conn = await request('mm.setFocus', { manual: !state.conn.focus?.manual })
      render()
      break
    case 'btn-summary':
    case 'btn-summary-inline':
      if (state.summary?.key === currentViewKey() && target.id === 'btn-summary') {
        state.summary = null
        render()
      } else {
        await runSummary()
      }
      break
    case 'btn-close-summary':
      state.summary = null
      render()
      break
    case 'btn-switcher':
      openSwitcher()
      break
    case 'btn-bots':
    case 'btn-reload-bots':
      await openBots()
      break
    case 'btn-close-bots':
      closeBots()
      break
    case 'btn-disable-bots':
    case 'btn-save-bots': {
      const view = state.botSettings
      if (!view || view.saving) break
      view.saving = true
      view.error = ''
      render()
      try {
        const routes = view.bots.flatMap(({ id, name }) => {
          const route = view.routes.find(r => r.id === id)
          const aliases = (view.aliases[id] || '').split(',').map(a => a.trim()).filter(Boolean)
          if (!route && !aliases.length) return []
          return [{ id, name, channelId: route?.channelId || '', aliases, disabled: !route || !!route.disabled }]
        })
        const saved = await request('mm.setBotRoutes', target.id === 'btn-disable-bots' ? { routes: [], disableAll: true } : { routes }, { timeoutMs: 35000 })
        cacheBots(view.bots, saved.routes)
        if (view === state.botSettings) closeBots()
      } catch (err) {
        view.saving = false
        view.error = err.message || 'Could not save. Refresh the bot list and try again.'
        if (view === state.botSettings) render()
      }
      break
    }
    case 'btn-setup':
      state.setup = { checking: false, result: null, failed: false }
      pendingFocus = 'btn-check-setup'
      render()
      break
    case 'btn-close-setup':
      closeSetup()
      break
    case 'btn-check-setup': {
      const setup = state.setup
      if (!setup || setup.checking) return
      setup.checking = true
      setup.failed = false
      setup.result = null
      render()
      try {
        setup.result = await request('mm.setupChecks')
      } catch {
        setup.failed = true
      } finally {
        setup.checking = false
        if (state.setup === setup) render()
      }
      break
    }
    case 'btn-settings':
      state.showSettings = true
      render()
      void request('mm.notifyLog')
        .then(({ entries }) => {
          state.notifyLog = entries
          render()
        })
        .catch(() => undefined)
      break
    case 'btn-close-modal':
      state.showSettings = false
      state.showNewDm = false
      state.task = null
      state.linear = null
      state.switcher = null
      render()
      break
    case 'modal-close-bg':
      if (ev.target.id === 'modal-close-bg') {
        if (state.botSettings) return closeBots()
        if (state.setup) return closeSetup()
        state.showSettings = false
        state.showNewDm = false
        state.task = null
        state.linear = null
        state.switcher = null
        render()
      }
      break
    case 'btn-test-notify':
      // Five seconds to switch to another app and see the banner as it really comes.
      state.notifyTest = 'wait'
      render()
      setTimeout(async () => {
        const res = await request('mm.testNotify').catch((err) => ({ delivered: false, error: err.message }))
        state.notifyTest = res.delivered
          ? 'Sent. No banner? Check System Settings → Notifications → Orca (style: Alerts) and Focus / Do Not Disturb.'
          : `Not sent: ${res.error || 'Orca refused'}`
        render()
      }, 5000)
      break
    case 'btn-logout':
      state.showSettings = false
      await request('mm.logout')
      state.channels = []
      state.categories = []
      state.teams = []
      state.activeChannelId = null
      state.activeThreadRootId = null
      render()
      break
    case 'btn-new-dm':
      state.showNewDm = true
      state.dmQuery = ''
      render()
      request('mm.users', {}).then((res) => {
        state.dmUsers = res.users
        render()
      })
      break
    case 'btn-cancel-edit':
      state.editingPostId = null
      render()
      break
    case 'btn-attach':
      document.getElementById('file-input')?.click()
      break
    case 'btn-send':
      await sendCurrentMessage(state.activeThreadRootId || undefined)
      break
    case 'btn-ctx-menu':
      if (state.ctxMenu) {
        state.ctxMenu = null
        render()
        break
      }
      state.ctxMenu = { terminals: [] }
      render()
      request('mm.terminals')
        .then((res) => {
          if (state.ctxMenu) state.ctxMenu.terminals = res.terminals
          render()
        })
        .catch(() => undefined)
      break
    case 'btn-bind': {
      const ch = activeChannel()
      if (!ch) break
      const bound = boundChannelId() === ch.id
      state.orca = await request('mm.bindChannel', { channelId: bound ? null : ch.id })
      render()
      break
    }
    case 'btn-viewer-close':
      closeViewer()
      break
    case 'viewer-bg':
    case 'viewer-stage':
      // A click on the dark area around the image closes the viewer.
      if (ev.target.id === 'viewer-bg' || ev.target.id === 'viewer-stage') closeViewer()
      break
    case 'viewer-img':
      state.viewer.zoom = !state.viewer.zoom
      render()
      break
    case 'btn-viewer-prev':
      stepViewer(-1)
      break
    case 'btn-viewer-next':
      stepViewer(1)
      break
    case 'btn-li-create':
      await createLinearIssues()
      break
    case 'btn-summary-linear':
      if (state.summary?.src) await openLinearModal(state.summary.src)
      break
    case 'btn-task-submit':
      await submitTask()
      break
  }
})

// Scroll events do not bubble, so listen in the capture phase.
appEl.addEventListener(
  'scroll',
  (ev) => {
    if (ev.target.id === 'msg-scroll' && !state.activeThreadRootId && ev.target.scrollTop < 150) {
      void loadOlderPosts()
    }
  },
  true
)

appEl.addEventListener('input', (ev) => {
  const el = ev.target
  if (el.dataset.aliases && state.botSettings) state.botSettings.aliases[el.dataset.aliases] = el.value
  if (el.id === 'f-url') state.loginForm.serverUrl = el.value
  if (el.id === 'f-login') state.loginForm.loginId = el.value
  if (el.id === 'f-pass') state.loginForm.password = el.value
  if (el.id === 'f-mfa') state.loginForm.mfaToken = el.value
  if (el.id === 'edit-textarea') {
    state.editDraft = el.value
  }
  if (el.id === 'switcher-input' && state.switcher) updateSwitcherQuery(el.value)
  if (el.id === 'inbox-reply-input' && state.inboxReply) state.inboxReply.text = el.value
  if (el.dataset?.liField && state.linear && el.type !== 'checkbox' && el.tagName !== 'SELECT') {
    state.linear.issues[Number(el.dataset.liIndex)][el.dataset.liField] = el.value
  }
  if (el.id === 'li-repo' && state.linear) state.linear.repo = el.value
  if (el.id === 'task-name' && state.task) state.task.name = el.value
  if (el.id === 'task-extra' && state.task) state.task.extra = el.value
  if (el.id === 'composer-input') {
    const key = draftKey()
    state.drafts[key] = el.value
    saveDraftsSoon()
    updateAutocomplete(el)
    const now = Date.now()
    if (state.activeChannelId && now - lastTypingSentAt > 3000) {
      lastTypingSentAt = now
      void request('mm.typing', {
          channelId: state.activeChannelId,
          parentId: state.activeThreadRootId || undefined,
        })
        .catch(() => undefined)
    }
  }
  if (el.id === 'dm-search') {
    state.dmQuery = el.value
    void request('mm.users', { query: state.dmQuery }).then((res) => {
      state.dmUsers = res.users
      render()
    })
  }
})

appEl.addEventListener('change', async (ev) => {
  const el = ev.target
  if (el.id === 'file-input') {
    const files = [...(el.files ?? [])]
    el.value = ''
    await uploadFiles(files)
    return
  }
  if (el.id === 'thread-channel') {
    state.threadsView.channelId = el.value
    render()
    return
  }
  if (el.id === 'team-select') {
    state.selectedTeamId = el.value
    await loadTeamsAndChannels(true)
    render()
  }
  if (el.dataset?.liField && state.linear && (el.type === 'checkbox' || el.tagName === 'SELECT' || el.type === 'date')) {
    const issue = state.linear.issues[Number(el.dataset.liIndex)]
    issue[el.dataset.liField] = el.type === 'checkbox' ? el.checked : el.value
    render()
  }
  if (el.id === 'li-tracker' && state.linear) {
    state.linear.tracker = el.value
    state.linear.error = ''
    render()
  }
  if (el.id === 'li-team' && state.linear) await changeLinearTeam(el.value)
  if (el.id === 'li-postback' && state.linear) state.linear.postBack = el.checked
  if (el.id === 'task-project' && state.task) state.task.projectId = el.value
  if (el.id === 'task-agent' && state.task) state.task.agent = el.value
  if (el.id === 'chk-focus-auto') {
    state.conn = await request('mm.setFocus', { auto: el.checked })
    render()
  }
  if (el.id === 'sel-reports') {
    state.orca = await request('mm.setAgentReports', { mode: el.value })
    render()
  }
  if (el.dataset.botId && state.botSettings) {
    const view = state.botSettings
    const bot = view.bots.find(b => b.id === el.dataset.botId)
    if (!bot) return
    if (state.botSettings !== view) return
    cacheBots(view.bots, view.routes)
    view.routes = view.routes.filter(r => r.id !== bot.id)
    if (el.value !== 'off') view.routes.push({ id: bot.id, name: bot.name, channelId: el.value === 'all' ? '' : el.value })
    render()
  }
  if (el.id === 'sel-notify') {
    state.conn = await request('mm.setSettings', { notifyMode: el.value })
    render()
  }
})

document.addEventListener('keydown', (ev) => {
  if (state.botSettings) {
    if (ev.key === 'Escape') closeBots()
    return
  }
  if (state.setup) {
    if (ev.key === 'Escape') closeSetup()
    return
  }
  if (state.viewer) {
    if (ev.key === 'Escape') {
      closeViewer()
    } else if (ev.key === 'ArrowLeft') {
      stepViewer(-1)
    } else if (ev.key === 'ArrowRight') {
      stepViewer(1)
    }
    return
  }
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k' && state.conn.me) {
    ev.preventDefault()
    if (state.switcher) {
      state.switcher = null
      render()
    } else {
      openSwitcher()
    }
  }
})

appEl.addEventListener('keydown', (ev) => {
  const id = ev.target.id
  if (id === 'switcher-input' && state.switcher) {
    const items = switcherItems()
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      const n = Math.max(1, items.length)
      state.switcher.index = (state.switcher.index + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n
      render()
    } else if (ev.key === 'Enter') {
      ev.preventDefault()
      void activateSwitcherItem(items[state.switcher.index])
    } else if (ev.key === 'Escape') {
      state.switcher = null
      render()
    }
    return
  }
  if (id === 'composer-input' && state.ac && !ev.isComposing) {
    const count = state.ac.items.length
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      state.ac.index = (state.ac.index + (ev.key === 'ArrowDown' ? 1 : count - 1)) % count
      render()
      return
    }
    if (ev.key === 'Enter' || ev.key === 'Tab') {
      ev.preventDefault()
      applyAutocomplete(state.ac.index)
      return
    }
    if (ev.key === 'Escape') {
      acSeq++
      state.ac = null
      render()
      return
    }
  }
  if (id === 'composer-input' && ev.key === 'ArrowUp' && !ev.target.value) {
    if (editLastOwnPost()) ev.preventDefault()
    return
  }
  if (id === 'composer-input' && ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault()
    void sendCurrentMessage(state.activeThreadRootId || undefined)
  }
  if (id === 'edit-textarea' && ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault()
    void saveEdit(state.editingPostId)
  }
  if (id === 'inbox-reply-input' && ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault()
    void sendInboxReply(state.inboxReply?.key)
  }
  if (id === 'inbox-reply-input' && ev.key === 'Escape') {
    state.inboxReply = null
    render()
  }
  if (id === 'edit-textarea' && ev.key === 'Escape') {
    state.editingPostId = null
    pendingFocus = 'composer-input'
    render()
  }
  if (ev.key === 'Escape' && state.reactPickerPostId) {
    state.reactPickerPostId = null
    render()
  }
  if (ev.target.id === 'new-cat-input' && ev.key === 'Enter') {
    const name = ev.target.value.trim()
    if (name) void runChannelAction(ev.target.dataset.chId, 'newCategory', undefined, name)
    return
  }
  if (ev.key === 'Escape' && state.channelMenu) {
    state.channelMenu = null
    render()
  }
})

// A video the panel's Chromium cannot decode (often .mov) offers the default app instead.
appEl.addEventListener(
  'error',
  (ev) => {
    if (ev.target.id !== 'viewer-video' || !state.viewer) return
    const f = state.viewer.files[state.viewer.index]
    const url = state.videoCache[f.id]
    if (typeof url === 'string') URL.revokeObjectURL(url)
    state.videoCache[f.id] = { error: 'This video format does not play in the panel.' }
    render()
  },
  true
)

// Right click on a channel row opens its actions menu.
appEl.addEventListener('contextmenu', (ev) => {
  const row = ev.target.closest('.channel-item[data-channel-id]')
  if (!row) return
  ev.preventDefault()
  state.channelMenu = { channelId: row.dataset.channelId, leaveArmed: false }
  render()
})

appEl.addEventListener('paste', (ev) => {
  if (ev.target.id !== 'composer-input') return
  const files = [...(ev.clipboardData?.files ?? [])]
  if (!files.length) return
  ev.preventDefault()
  void uploadFiles(files)
})

appEl.addEventListener('dragover', (ev) => {
  if (state.activeChannelId && ev.dataTransfer?.types?.includes('Files')) ev.preventDefault()
})

appEl.addEventListener('drop', (ev) => {
  if (!state.activeChannelId || !ev.dataTransfer?.files?.length) return
  ev.preventDefault()
  void uploadFiles([...ev.dataTransfer.files])
})

appEl.addEventListener('submit', async (ev) => {
  if (ev.target.id !== 'login-form') return
  ev.preventDefault()
  state.loginLoading = true
  state.conn.error = null
  state.loginError = ''
  render()

  try {
    const res = await request('mm.login', state.loginForm)
    if (res.ok) {
      await applySession(res.state)
      state.loginForm.password = ''
      state.loginForm.mfaToken = ''
      state.mfaRequired = false
    } else {
      state.loginError = res.error
      if (res.mfaRequired) state.mfaRequired = true
    }
  } catch (err) {
    state.loginError = err.message || 'Sign-in failed'
  } finally {
    state.loginLoading = false
    render()
  }
})

// Restore local chat data only after the worker has verified the account.
async function applySession(next) {
  const account = next.accountPrefix || ''
  if (state.conn.accountPrefix && account !== state.conn.accountPrefix) {
    if (draftsTimer) {
      clearTimeout(draftsTimer)
      draftsTimer = null
      const key = state.conn.accountPrefix + 'drafts'
      void orca.host.call('storage.set', { key, value: state.drafts }).catch(() => undefined)
    }
    clearTimeout(threadsReloadTimer)
    threadsReloadTimer = null
    for (const url of Object.values(state.videoCache)) {
      if (typeof url === 'string') URL.revokeObjectURL(url)
    }
    releasePreview()
    state = structuredClone(initialState)
    updateCallTones()
    pendingGithub.clear()
    pendingLinear.clear()
    for (const key of Object.keys(callInfo)) delete callInfo[key]
    lastViewKey = pendingScroll = pendingFocus = null
  }
  const restore = account && account !== state.conn.accountPrefix
  state.conn = next
  if (next.serverUrl && !state.loginForm.loginId) state.loginForm.serverUrl = next.serverUrl
  if (!restore) return
  const view = state
  const roster = state.botRoster
  void request('mm.botSuggestions', undefined, { timeoutMs: 35000 }).then(({ bots, routes }) => {
    if (view !== state || roster !== state.botRoster) return
    cacheBots(bots, routes)
    const el = document.getElementById('composer-input')
    if (el && document.activeElement === el && el.value.trimStart().startsWith('@')) updateAutocomplete(el)
    else render()
  }).catch(() => undefined)
  const read = key => orca.host.call('storage.get', { key: account + key }).then(r => r?.value).catch(() => null)
  const [pins, cats, drafts, workspace] = await Promise.all([
    read('pinnedThreads'), read('collapsedCats'), read('drafts'), request('mm.orcaState').catch(() => null),
  ])
  if (view !== state) return
  if (Array.isArray(pins)) state.pinnedThreads = pins.filter(p => typeof p?.rootId === 'string')
  if (cats && typeof cats === 'object') state.collapsedCats = cats
  if (drafts && typeof drafts === 'object') state.drafts = drafts
  if (workspace) state.orca = workspace
  await loadTeamsAndChannels(false)
}

orca.plugin.on('mm.stateChanged', async (next) => {
  await applySession(next).catch(() => undefined)
  render()
})

orca.plugin.on('mm.postCreated', ({ post, author }) => {
  if (author) state.users[author.id] = author
  // Unread counters come from the worker in `mm.channelChanged`.
  // A reply in a thread that is not open stays unread.
  const viewing =
    post.channelId === state.activeChannelId &&
    (!post.rootId || post.rootId === state.activeThreadRootId) &&
    document.visibilityState === 'visible'
  if (viewing && post.userId !== state.conn.me?.id) {
    void request('mm.markRead', { channelId: post.channelId }).catch(() => undefined)
  }
  if (post.channelId === state.activeChannelId) {
    appendPostLocally(post)
  } else {
    scheduleRender()
  }
})

orca.plugin.on('mm.postUpdated', ({ post, author }) => {
  if (author) state.users[author.id] = author
  if (state.feed.posts[post.id]) state.feed.posts[post.id] = withReplyCount(post, state.feed.posts[post.id])
  if (state.thread.posts[post.id]) state.thread.posts[post.id] = post
  scheduleRender()
})

orca.plugin.on('mm.postDeleted', ({ postId }) => {
  delete state.feed.posts[postId]
  state.feed.order = state.feed.order.filter((id) => id !== postId)
  delete state.thread.posts[postId]
  state.thread.order = state.thread.order.filter((id) => id !== postId)
  scheduleRender()
})

orca.plugin.on('mm.reactionChanged', ({ postId, reaction, added }) => {
  applyReaction(postId, reaction, added)
  scheduleRender()
})

orca.plugin.on('mm.channelChanged', ({ channel }) => {
  const idx = state.channels.findIndex((c) => c.id === channel.id)
  if (idx >= 0) state.channels[idx] = channel
  // A channel of another team does not belong in this list.
  else if (channel.teamId === state.selectedTeamId || channel.type === 'D' || channel.type === 'G') state.channels.unshift(channel)
  scheduleRender()
})

orca.plugin.on('mm.workspaceChanged', async ({ workspace, channelId }) => {
  state.orca.workspace = workspace
  if (channelId && state.conn.me && !state.editingPostId && channelId !== state.activeChannelId) {
    await openChannel(channelId)
    return
  }
  scheduleRender()
})

orca.plugin.on('mm.notifyLogChanged', ({ entries }) => {
  state.notifyLog = entries
  if (state.showSettings) scheduleRender()
})

orca.plugin.on('mm.inboxChanged', ({ items, users }) => {
  const now = new Set(items.map((i) => i.rootId))
  // A card that left means the thread was read (a snoozed one keeps its time): no reload needed.
  for (const item of state.inbox) if (!now.has(item.rootId)) markThreadReadLocally(item.rootId)
  // A new reply in a known thread: keep its place in the list when it is read later.
  for (const item of items) {
    const t = state.threads.list.find((x) => x.root.id === item.rootId)
    if (t && item.at > t.lastReplyAt) t.lastReplyAt = item.at
  }
  state.inbox = items
  Object.assign(state.users, users)
  if (state.inboxReply && !items.some((i) => i.key === state.inboxReply.key)) state.inboxReply = null
  // Only a card for a thread the list does not know yet needs the list from the server.
  if (state.threads.loaded && items.some((i) => !state.threads.list.some((t) => t.root.id === i.rootId))) {
    reloadThreadsSoon()
  }
  scheduleRender()
})

orca.plugin.on('mm.statusChanged', ({ userId, status }) => {
  state.statuses[userId] = status
  scheduleRender()
})

orca.plugin.on('mm.resync', async () => {
  if (!state.conn.me) return
  await loadTeamsAndChannels(false).catch(() => undefined)
  const channelId = state.activeChannelId
  if (channelId) {
    const res = await request('mm.posts', { channelId, perPage: 60 }).catch(() => null)
    if (res && state.activeChannelId === channelId) {
      Object.assign(state.users, res.users)
      Object.assign(state.feed.posts, res.posts)
      state.feed.order = Object.values(state.feed.posts)
        .sort((a, b) => b.createAt - a.createAt)
        .map((p) => p.id)
      loadVisibleMedia(Object.values(res.posts))
    }
  }
  const rootId = state.activeThreadRootId
  if (rootId) {
    const res = await request('mm.thread', { rootId }).catch(() => null)
    if (res && state.activeThreadRootId === rootId) {
      Object.assign(state.users, res.users)
      state.thread = { order: res.order, posts: res.posts, loading: false }
    }
  }
  scheduleRender()
})

orca.plugin.on('mm.channelsDirty', async () => {
  if (!state.conn.me) return
  await loadTeamsAndChannels(false).catch(() => undefined)
  scheduleRender()
})

orca.plugin.on('mm.typing', ({ channelId, displayName, parentId }) => {
  state.typingByChannel[channelId] = { displayName, at: Date.now(), parentId: parentId || '' }
  if (channelId === state.activeChannelId) {
    scheduleRender()
    setTimeout(() => {
      if (state.activeChannelId === channelId) scheduleRender()
    }, 3600)
  }
})

// Toasts: a new DM, mention or thread reply slides in at the top when the panel shows something else.
const toastHost = document.createElement('div')
toastHost.className = 'toasts'
document.body.appendChild(toastHost)
const TOAST_MS = 8000
let toastSeq = 0

function isShowing(t) {
  if (t.rootId) return state.activeThreadRootId === t.rootId
  return state.activeChannelId === t.channelId && !state.activeThreadRootId
}

function dismissToast(el) {
  if (!el?.isConnected) return
  el.classList.add('leaving')
  setTimeout(() => el.remove(), 180)
}

function scheduleToastEnd(el) {
  setTimeout(() => {
    // Keep it while the pointer rests on it.
    if (el.matches(':hover')) scheduleToastEnd(el)
    else dismissToast(el)
  }, TOAST_MS)
}

function showToast(t) {
  if (document.visibilityState !== 'visible' || isShowing(t)) return
  const el = document.createElement('div')
  el.className = `toast ${t.urgent ? 'urgent' : ''}`
  el.dataset.toast = String(++toastSeq)
  el.dataset.channelId = t.channelId
  el.dataset.rootId = t.rootId
  el.setAttribute('role', 'status')
  el.innerHTML = `
    ${t.userId ? avatarHtml(t.userId, t.title, 'sm') : `<span class="toast-icon">${icon('message')}</span>`}
    <span class="toast-main">
      <span class="toast-title">${escapeHtml(t.title)}</span>
      <span class="toast-text">${escapeHtml(t.text)}</span>
    </span>
    <button class="icon-btn toast-close" data-toast-close aria-label="Dismiss">${icon('x')}</button>`
  toastHost.prepend(el)
  // Three at most: the oldest leaves first.
  for (const extra of [...toastHost.children].slice(3)) dismissToast(extra)
  scheduleToastEnd(el)
}

async function openTarget(target) {
  if (!target?.channelId) return
  state.setup = null
  state.botSettings = null
  state.showSettings = false
  await openChannel(target.channelId)
  if (target.rootId) await openThread(target.rootId)
  render()
}

toastHost.addEventListener('click', async (event) => {
  const el = event.target.closest('.toast')
  if (!el) return
  dismissToast(el)
  if (event.target.closest('[data-toast-close]')) return
  await openTarget({ channelId: el.dataset.channelId, rootId: el.dataset.rootId })
})

orca.plugin.on('mm.toast', (t) => showToast(t))

/** After a press on the status bar item: open the newest message. */
async function takeOpenTarget() {
  const { target } = await request('mm.takeOpenTarget').catch(() => ({ target: null }))
  if (target) {
    for (const el of [...toastHost.children]) dismissToast(el)
    await openTarget(target)
  }
}

orca.plugin.on('mm.openTarget', () => void takeOpenTarget())

async function takeCallPicker() {
  const { open } = await request('mm.takeCallPicker').catch(() => ({ open: false }))
  if (open) openSwitcher('call')
}
orca.plugin.on('mm.callPicker', () => void takeCallPicker())

window.addEventListener('focus', () => syncViewing())
window.addEventListener('blur', () => syncViewing())

document.addEventListener('visibilitychange', () => {
  syncViewing()
  if (document.visibilityState === 'visible' && state.activeChannelId) {
    const ch = activeChannel()
    if (ch && (ch.unreadCount > 0 || ch.mentionCount > 0)) {
      ch.unreadCount = 0
      ch.mentionCount = 0
      void request('mm.markRead', { channelId: state.activeChannelId }).catch(() => undefined)
      render()
    }
  }
})

orca.on('theme', () => render())

// Tooltips: one floating element for every [data-tip]; faster than native titles and themed.
const tipEl = document.createElement('div')
tipEl.className = 'tip'
tipEl.setAttribute('role', 'tooltip')
document.body.appendChild(tipEl)
let tipTarget = null
let tipTimer = null
let tipHiddenAt = 0

function hideTip() {
  clearTimeout(tipTimer)
  if (tipTarget && tipEl.classList.contains('show')) tipHiddenAt = Date.now()
  tipTarget = null
  tipEl.classList.remove('show')
}

function showTip(el) {
  if (!el.isConnected || !el.dataset.tip) return
  tipEl.innerHTML = `${escapeHtml(el.dataset.tip)}${el.dataset.tipKey ? `<kbd>${escapeHtml(el.dataset.tipKey)}</kbd>` : ''}`
  tipEl.classList.add('show')
  const r = el.getBoundingClientRect()
  const w = tipEl.offsetWidth
  const h = tipEl.offsetHeight
  let top = r.bottom + 6
  if (top + h > window.innerHeight - 4) top = r.top - h - 6
  const left = Math.max(6, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 6))
  tipEl.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
}

function queueTip(el) {
  if (el === tipTarget) return
  hideTip()
  if (!el) return
  tipTarget = el
  // Moving from one tooltip to the next shows it at once, like a toolbar.
  const delay = Date.now() - tipHiddenAt < 500 ? 0 : 400
  tipTimer = setTimeout(() => showTip(el), delay)
}

document.addEventListener('mouseover', (ev) => queueTip(ev.target.closest?.('[data-tip]') ?? null))
document.addEventListener('focusin', (ev) => {
  if (ev.target.matches?.(':focus-visible') && ev.target.dataset?.tip) queueTip(ev.target)
})
document.addEventListener('focusout', hideTip)
document.addEventListener('mousedown', hideTip, true)
// Wheel, not scroll: the panel scrolls the feed itself on render, which must not hide the tooltip.
document.addEventListener('wheel', hideTip, { capture: true, passive: true })
document.addEventListener('keydown', hideTip, true)

async function init() {
  render()
  try {
    await applySession(await request('mm.state'))
    void request('mm.linearTeams', { channelId: '' })
      .then((res) => {
        const keys = res.teams.map((t) => t.key.replace(/[^A-Z0-9]/g, '')).filter(Boolean)
        if (!keys.length) return
        linearIdRe = new RegExp(`(^|[\\s(>])((?:${keys.join('|')})-\\d+)\\b`, 'g')
        scheduleRender()
      })
      .catch(() => undefined)
  } catch (err) {
    state.conn.error = err.message || 'The worker does not respond'
  }
  syncViewing()
  render()
  if (state.conn.me) void takeOpenTarget()
  if (state.conn.me) void takeCallPicker()
}

void init()
