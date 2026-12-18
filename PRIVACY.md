# Data and connections

The plugin has no hosted service or analytics endpoint. Use it with a Mattermost
server you trust. Review the access list in the README before installation.

## Sign-in and local data

The worker sends credentials to the Mattermost URL you enter. Choose HTTPS.
It keeps the session token and server URL together in Orca secrets. The password
is not persisted by the plugin. A different server requires a fresh login.

Plugin storage can contain drafts, pinned message text, notification history,
reminders, thread data and worktree bindings. These are separate from secrets.
Account-specific data uses a storage prefix derived from the server URL and
Mattermost user ID. This keeps accounts separate in the UI but does not protect
them from someone with access to your local files. Older records without a
verified owner are left untouched and are not displayed. Signing out removes the session token but does not erase all local content.
Use a separate Orca profile for each account on a shared machine. Desktop
notifications can show message text. Opening an attachment can leave a local
copy in the system temporary directory or your chosen destination.

## Optional integrations

- For bot pictures the worker reads the matching local `~/.orca/bots/<name>/bot.json`,
  an uploaded `avatar.png` or a mascot and outfit from the installed Orca app.
  Pictures stay local. Missing or oversized pictures fall back to initials.
  As with people, mention search text is sent to Mattermost to look up users.
- Bot mentions are opt-in per account, computer and bot. The worker uses
  the Orca CLI to discover bots and passes your question and context
  as an automation prompt through local process arguments. This can include
  your later replies in that thread even without another mention, quoted
  messages, alert cards, other participants’ messages, names, links and file names from the
  original post and up to ten earlier replies. The bot can request one
  Mattermost search. The plugin filters results by channel ID and passes up
  to five excerpts from the same conversation to a second bot run.
  The bot, its configured provider and tools can process this information. Orca may retain bot chat
  history. To resume after restart, the plugin keeps channel, thread and bot
  identifiers, bot names and timestamps locally for up to 256 conversations
  per account. It does not save message text for this purpose. Send `stop`
  or `стоп` in the thread to clear its association. The plugin stores routing preferences, bot aliases and up to 256 recent
  request post IDs locally. It sends the answer back to the same Mattermost
  thread under your account without a preview or further confirmation.

- **Check integrations** runs GitHub CLI and Claude Code authentication status
  checks, lists Linear teams and visible Orca projects, and requests `/healthz`
  on the configured gateway without a Mattermost token. The worker returns
  only yes/no results to the panel. The tools may contact their providers.

- When rendering links, the worker may request GitHub metadata through `gh`
  and Linear metadata through Orca. This discloses repository and issue identifiers.
- Summaries and issue drafts pass discussion text to Claude CLI. Its configured
  model provider may process this text remotely. Tools are disabled for these requests.
- GitHub receives selected titles and bodies when you create issues. Linear also
  receives the source reference and selected metadata. Review drafts for sensitive
  details. Linear can post links to the thread if you leave that option selected.
- Starting an agent shares the thread and its link with the chosen agent.
  Its report goes to the thread and can go to a linked Linear issue. Other agent
  reports are off by default. Review inserted diffs and terminal text before sending.
- Optional calls send a Mattermost session token to your trusted gateway to
  start a call. Status checks disclose invite IDs. Joining opens a browser with
  your display name. In the example gateway, anyone with a valid invite can
  join and view participant names. See [calls](docs/calls.md).
