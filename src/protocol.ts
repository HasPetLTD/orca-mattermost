import type { CreatedIssue, IssueDraft, IssueInput, LinearIssueInfo, LinearMember, LinearTeam } from './linear'
export type ConnectionStatus =
  | 'logged_out'
  | 'connecting'
  | 'online'
  | 'reconnecting'
  | 'auth_required'

export type NotifyMode = 'server' | 'mentions' | 'all' | 'mute'

export type AgentReportMode = 'off' | 'dm' | 'bound'

export type ContextKind = 'branch' | 'terminal' | 'diffstat' | 'diff' | 'agents'

export type GithubInfo = {
  kind: 'pr' | 'issue' | 'commit'
  title: string
  state: string
  ref: string
  repo: string
}

export type OrcaWorkspace = { id: string; name: string; branch: string }

export type OrcaState = {
  workspace: OrcaWorkspace | null
  bindings: Record<string, string>
  agentReports: AgentReportMode
}

export type MmUser = {
  id: string
  username: string
  firstName: string
  lastName: string
  nickname: string
  displayName: string
}

export type MmTeam = {
  id: string
  name: string
  displayName: string
}

export type MmChannel = {
  id: string
  teamId: string
  type: 'O' | 'P' | 'D' | 'G'
  name: string
  displayName: string
  header: string
  purpose: string
  lastPostAt: number
  totalMsgCount: number
  msgCount: number
  mentionCount: number
  unreadCount: number
  lastViewedAt: number
  muted: boolean
  desktopNotify: string
  dmUserId?: string
  preview?: ChannelPreview
}

export type ChannelPreview = { userId: string; text: string; at: number }

export type InboxItem = {
  key: string
  kind: 'dm' | 'mention' | 'thread'
  channelId: string
  channelName: string
  channelType: 'O' | 'P' | 'D' | 'G'
  rootId: string
  post: MmPost
  count: number
  at: number
}

/** A thread I follow, for the Threads tab. */
export type FollowedThread = {
  root: MmPost
  channelId: string
  channelName: string
  channelType: 'O' | 'P' | 'D' | 'G'
  unreadReplies: number
  replyCount: number
  lastReplyAt: number
  participantIds: string[]
  /** Set while the thread's card is snoozed: when it comes back. */
  snoozedUntil?: number
}

/** One line of the notification log: what happened to a message, and why. */
export type NotifyLogEntry = {
  at: number
  outcome: 'shown' | 'failed' | 'held' | 'skipped' | 'event'
  title: string
  text: string
  reason?: string
  channelId?: string
  postId?: string
  rootId?: string
}

export type MmCategory = {
  id: string
  type: 'favorites' | 'channels' | 'direct_messages' | 'custom'
  displayName: string
  sorting: string
  collapsed: boolean
  channelIds: string[]
}

export type MmReaction = {
  userId: string
  emojiName: string
}

export type MmFileInfo = {
  id: string
  name: string
  extension: string
  size: number
  mimeType: string
  hasPreviewImage: boolean
  width?: number
  height?: number
}

export type MmPost = {
  deleted?: boolean
  id: string
  channelId: string
  userId: string
  rootId: string
  message: string
  createAt: number
  updateAt: number
  editAt: number
  type: string
  replyCount: number
  files: MmFileInfo[]
  reactions: MmReaction[]
  /** Bot message attachments (alerts, CI). `message` also holds their text for previews and notifications. */
  attachments: MmAttachment[]
  orcaBotReply?: boolean
  /** The message text without the attachment text. */
  ownMessage: string
}

export type MmAttachment = {
  color: string
  pretext: string
  title: string
  titleLink: string
  text: string
  fields: { title: string; value: string; short: boolean }[]
  footer: string
}

export type BotRoute = { id: string; name: string; channelId: string; aliases?: string[]; disabled?: boolean }
export type BotOutfit = { image: string; sheet: number[]; rect: number[]; at: number[]; faceRect?: number[] }
export type BotOptions = {
  bots: { id: string; name: string; paused: boolean; picture?: string; color?: string; outfit?: BotOutfit }[]
  routes: BotRoute[]
}

export type MmStateSnapshot = {
  status: ConnectionStatus
  serverUrl: string
  accountPrefix: string
  callsGateway: string
  notifyMode: NotifyMode
  me: MmUser | null
  error: string | null
  unreadMentions: number
  unreadMessages: number
  focus: FocusState
}

/** A call on the calls gateway (LiveKit): who is in it now. */
export type CallInfo = {
  valid: boolean
  expiresAt?: number
  participants: { name: string }[]
}

export type FocusState = {
  /** Notifications are held right now. */
  active: boolean
  manual: boolean
  /** Turn focus on while an Orca agent works. */
  auto: boolean
  agentsBusy: boolean
  held: number
}

export type { CallState, IncomingCall, OutgoingCall } from './calls'
import type { CallState } from './calls'

export {}

declare module 'orca' {
  interface PluginRequests {
    'mm.state': { output: MmStateSnapshot }
    'mm.botSuggestions': { output: BotOptions }
    'mm.botOptions': { output: BotOptions }
    'mm.setBotRoutes': { input: { routes: BotRoute[]; disableAll?: boolean }; output: { routes: BotRoute[] } }
    'mm.setupChecks': {
      output: { github: boolean; claude: boolean; linear: boolean; project: boolean; gateway: boolean }
    }
    'mm.login': {
      input: { serverUrl: string; loginId: string; password: string; mfaToken?: string }
      output: { ok: true; state: MmStateSnapshot } | { ok: false; mfaRequired: boolean; error: string }
    }
    'mm.logout': { output: { ok: true } }
    'mm.setFocus': {
      input: { manual?: boolean; auto?: boolean }
      output: MmStateSnapshot
    }
    'mm.setSettings': {
      input: { notifyMode?: NotifyMode }
      output: MmStateSnapshot
    }
    'mm.teams': { output: { teams: MmTeam[]; selectedTeamId: string | null } }
    'mm.channels': {
      input: { teamId: string; refresh?: boolean }
      output: { channels: MmChannel[]; categories: MmCategory[]; users: Record<string, MmUser> }
    }
    'mm.openAttachment': { input: { fileId: string; name: string; target: 'orca' | 'external' }; output: { opened: true } }
    'mm.linearTeams': { input: { channelId: string }; output: { teams: LinearTeam[]; defaultTeam: string } }
    'mm.linearInfo': { input: { ids: string[] }; output: { info: Record<string, LinearIssueInfo> } }
    'mm.linearMembers': { input: { team: string }; output: { members: LinearMember[] } }
    'mm.linearDraft': {
      input: { channelId: string; since?: number; rootId?: string }
      output: { issues: (IssueDraft & { assigneeHints: string[] })[]; count: number }
    }
    'mm.githubCreate': {
      input: { repo: string; title: string; description: string }
      output: CreatedIssue
    }
    'mm.linearCreate': {
      input: { channelId: string; rootId?: string; team: string; issues: IssueInput[]; postBack: boolean }
      output: { created: CreatedIssue[] }
    }
    'mm.channelAction': {
      input: { channelId: string; action: 'mute' | 'unmute' | 'move' | 'newCategory' | 'hide' | 'leave'; categoryId?: string; name?: string }
      output: { ok: true }
    }
    'mm.posts': {
      input: { channelId: string; before?: string; perPage?: number }
      output: {
        order: string[]
        posts: Record<string, MmPost>
        users: Record<string, MmUser>
        prevPostId: string
      }
    }
    'mm.thread': {
      input: { rootId: string }
      output: {
        order: string[]
        posts: Record<string, MmPost>
        users: Record<string, MmUser>
      }
    }
    'mm.startCall': { input: { channelId: string; title: string; rootId?: string }; output: { url: string } }
    'mm.takeCallPicker': { output: { open: boolean } }
    'mm.callState': { output: CallState }
    'mm.callAnswer': { output: { url: string } }
    'mm.callDecline': { output: { ok: true } }
    'mm.callCancel': { output: { ok: true } }
    'mm.callDismiss': { output: { ok: true } }
    'mm.callInfo': { input: { invites: string[] }; output: { info: Record<string, CallInfo> } }
    'mm.sendPost': {
      input: { channelId: string; message: string; rootId?: string; fileIds?: string[] }
      output: { post: MmPost }
    }
    'mm.uploadChunk': {
      input: {
        uploadId: string
        index: number
        base64: string
        done: boolean
        channelId: string
        name: string
        mimeType: string
      }
      output: { file: MmFileInfo | null }
    }
    'mm.openFile': {
      input: { path: string }
      output: { opened: boolean; path?: string; reason?: string }
    }
    'mm.githubInfo': {
      input: { urls: string[] }
      output: { info: Record<string, GithubInfo> }
    }
    'mm.summarize': {
      input: { channelId: string; since: number; rootId?: string }
      output: { text: string; count: number }
    }
    'mm.search': {
      input: { terms: string }
      output: {
        posts: (MmPost & { channelName: string; channelType: string })[]
        users: Record<string, MmUser>
      }
    }
    'mm.inbox': { output: { items: InboxItem[]; users: Record<string, MmUser>; snoozed: number } }
    'mm.threads': {
      output: { threads: FollowedThread[]; unfollowed: FollowedThread[]; users: Record<string, MmUser> }
    }
    'mm.threadFollow': {
      input: { rootId: string; follow: boolean }
      output: { ok: true }
    }
    'mm.threadsReadAll': { output: { ok: true } }
    'mm.inboxSnooze': {
      input: { key: string; until: number }
      output: { ok: true }
    }
    'mm.inboxDone': {
      input: { key: string }
      output: { ok: true }
    }
    'mm.testNotify': { output: { delivered: boolean; error?: string } }
    'mm.notifyLog': { output: { entries: NotifyLogEntry[] } }
    'mm.takeOpenTarget': { output: { target: { channelId: string; rootId: string } | null } }
    'mm.clientLog': {
      input: { message: string }
      output: { ok: true }
    }
    'mm.statuses': {
      input: { userIds: string[] }
      output: { statuses: Record<string, string> }
    }
    'mm.updatePost': {
      input: { postId: string; message: string }
      output: { post: MmPost }
    }
    'mm.deletePost': {
      input: { postId: string }
      output: { ok: true }
    }
    'mm.markRead': {
      input: { channelId: string }
      output: { ok: true }
    }
    'mm.setViewing': {
      input: { channelId: string | null; rootId?: string | null; visible: boolean; focused?: boolean }
      output: { ok: true }
    }
    'mm.users': {
      input: { query?: string }
      output: { users: MmUser[] }
    }
    'mm.openDm': {
      input: { userId: string }
      output: { channel: MmChannel }
    }
    'mm.avatar': {
      input: { userId: string }
      output: { mimeType: string; base64: string }
    }
    'mm.fileChunk': {
      input: { fileId: string; index: number; kind?: 'thumbnail' | 'preview' }
      output: { base64: string; index: number; chunkCount: number; size: number; mimeType: string }
    }
    'mm.orcaState': { output: OrcaState }
    'mm.bindChannel': {
      input: { channelId: string | null }
      output: OrcaState
    }
    'mm.setAgentReports': {
      input: { mode: AgentReportMode }
      output: OrcaState
    }
    'mm.terminals': { output: { terminals: { id: string; title?: string }[] } }
    'mm.context': {
      input: { kind: ContextKind; terminalId?: string }
      output: { text: string }
    }
    'mm.taskOptions': {
      output: {
        projects: { id: string; name: string; hostId: string | null }[]
        agents: string[]
        currentProjectId: string | null
      }
    }
    'mm.startTask': {
      input: {
        rootId: string
        projectId: string
        hostId?: string | null
        agent: string
        name: string
        extra?: string
      }
      output: { workspaceId: string }
    }
    'mm.react': {
      input: { postId: string; emojiName: string; add: boolean }
      output: { ok: true }
    }
    'mm.typing': {
      input: { channelId: string; parentId?: string }
      output: { ok: true }
    }
  }

  interface PluginPanelEvents {
    'mm.stateChanged': MmStateSnapshot
    'mm.postCreated': {
      post: MmPost
      author: MmUser | null
      channelId: string
    }
    'mm.postUpdated': {
      post: MmPost
      author: MmUser | null
    }
    'mm.postDeleted': {
      postId: string
      channelId: string
    }
    'mm.reactionChanged': {
      postId: string
      channelId: string
      reaction: MmReaction
      added: boolean
    }
    'mm.channelChanged': {
      channel: MmChannel
    }
    'mm.resync': Record<string, never>
    'mm.notifyLogChanged': { entries: NotifyLogEntry[] }
    'mm.openTarget': Record<string, never>
    'mm.toast': {
      title: string
      text: string
      channelId: string
      rootId: string
      postId: string
      userId: string
      urgent: boolean
    }
    'mm.inboxChanged': {
      items: InboxItem[]
      users: Record<string, MmUser>
      snoozed: number
    }
    'mm.workspaceChanged': {
      workspace: OrcaWorkspace | null
      channelId: string | null
    }
    'mm.statusChanged': {
      userId: string
      status: string
    }
    'mm.channelsDirty': {
      teamId?: string
    }
    'mm.typing': {
      channelId: string
      userId: string
      displayName: string
      parentId?: string
    }
  }
}
