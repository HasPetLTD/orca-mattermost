# Mattermost for Orca

Read channels and threads, turn a discussion into GitHub or Linear issues, and
start an agent in a new worktree from the Orca sidebar.

![Open a Mattermost thread, review a draft and create a GitHub issue](docs/demo.gif)

*This demo uses sample messages and simulates GitHub issue creation.*

<details>
<summary>View static screenshots of channels and the issue editor</summary>

<img src="docs/screenshots/channels.png" alt="Channels with unread messages and mentions" width="340"> <img src="docs/screenshots/issues.png" alt="Review a GitHub issue before submitting it" width="340">

</details>

## Install

This independent community plugin requires Orca 1.4.259 or newer.

Copy the link to [release v0.7.0](https://github.com/HasPetLTD/orca-mattermost/releases/tag/v0.7.0).
In Orca, open **Settings → Plugins → Add plugin → From a Git URL**,
paste the release URL and choose **Install**.

For a local install, download the source archive from the release page,
extract it and run this command from the folder containing `orca-plugin.json`.

```sh
orca plugin install .
```

Review the requested access and repeat the command with
the `--approve` fingerprint only if you trust the plugin.

## Connect your workspace

Open Mattermost in the sidebar. Enter
your HTTPS server URL and sign in with your email or username and password.
An MFA code is supported when requested by the server. Browser-only SSO is
not supported.

For example, if you normally visit `https://chat.example.org/team/channels/general`,
enter `https://chat.example.org`. Ask your administrator for your
[workspace URL](https://docs.mattermost.com/end-user-guide/collaborate/access-your-workspace.html)
or [deploy Mattermost with containers](https://docs.mattermost.com/deployment-guide/server/deploy-containers).
Confirm you can sign in to that server before connecting the plugin.

Chat works without GitHub, Linear, Claude or a calls server. No infrastructure
is provided. Read the [privacy notes](PRIVACY.md) before enabling integrations.

This plugin runs as a trusted worker with access to local code and terminal
output. Review [access](#access) before approving it. For GitHub installs, find the
Mattermost plugin ID with `orca plugin list` and run
`orca plugin update <plugin-id>` using that ID.

## Features

- **Agent reports** — see the outcome, elapsed time and worktree together in
  the sidebar. Bot replies show the bot name, and Cyrillic mentions are
  highlighted. [Preview both themes](docs/screenshots/agent-reports.png).

- **Orca bot mentions** — ask a registered local bot from the desktop, web or
  mobile Mattermost client using its original name or a Cyrillic or Latin alias. Type `@` at the start
  of a sidebar post or reply to see enabled bots, aliases and avatars with Orca outfits.
  Continue with replies or quoted alerts in the same thread. Send `stop` or `стоп` to end the conversation.
  Bots can read the current thread and request one search in the same conversation. [Choose where it can answer](#orca-bot-mentions).

- **Setup & Help** — open it from the sign-in screen or your avatar in the
  sidebar. Find setup guides, check optional integrations and report a bug.
  See [how to interpret the results](#integrations).

- **Account separation** — drafts, pinned threads, notification history, temporary
  attachments and worktree bindings are kept separately for each server and user.
  Configure agent reports per account in the panel. Older unscoped data remains
  on disk and is not automatically imported.

- **Home screen with two tabs:** *Channels* is the channel list. *Threads* shows threads you
  follow, DM threads included: pinned first, then new replies as cards you can reply to inline,
  open, mark done or snooze (1 h, 3 h, tomorrow 9:00), then snoozed ones with their time, then
  read ones. Opening a thread marks it read on the server. Filter by all / unread and by channel, mark all
  as read, pin a thread (from the Threads tab, a card, a message's actions or the thread itself;
  kept in the plugin), or stop following it: Mattermost then stops its notifications on every
  device until you reply in it again; "Not following" lets you follow it back. Search (⌘K) is at
  the top.
- **Channel list:** sidebar categories as in Mattermost, one line per channel with the time of
  the last message (the message itself on hover); unread section, muted channels dimmed. A channel
  counts new root posts only: thread replies go to the Threads tab, as in Mattermost with collapsed
  threads. Renames, removals and channels left on another device show up without a restart.
- **Channel actions:** right click or ⋯ on a row: mark as read, mute, add to favorites, move to a
  category or a new one, close a DM, leave a channel. Changes sync with Mattermost.
- **What did I miss?** ✦ summarizes unread messages or a thread with the local `claude` CLI
  (Haiku, no tools): highlights, what waits on you, open questions.
- **GitHub and Linear issues** — choose Issues on a thread or under a summary. Review drafts
  from Claude CLI, then select GitHub Issues and enter `owner/repo`, or choose a Linear team.
  GitHub uses the active `gh` account on github.com and receives only selected titles and
  descriptions. Linear supports assignees, priority, due dates and posting links back to the thread.
- **Focus mode:** ◐ holds notifications except DMs and sends one digest at the end; optional
  auto-focus while an Orca agent works.
- **Cmd+K:** jump to channels, DMs and people, search messages on the server.
- **Live developer text:** highlighted code and diffs, file paths open in Orca's editor, GitHub PR /
  issue / commit links show title and state (through the local `gh` CLI); Linear links and ids such
  as `APP-123` show title, state and assignee.
- **Optional calls** — connect a [trusted gateway](docs/calls.md) for your server
  to start and join calls from the sidebar. Calls are disabled by default.
  Joining opens the default browser.
- **Ringing (Slack style):** a call in a DM or group DM rings the others. The callee gets a
  notification, a red `📞 Alex calling` in the status bar and the panel opens with Accept / Decline
  and a ring tone; the call stops ringing after 45 s, when the caller cancels or when it is answered
  on another device. The caller sees "Calling Alex…" with Cancel, then "Alex joined", "declined"
  (a ❌ reaction on the call post) or "No answer"; a missed call edits the post to "Missed call". A
  call in a channel does not ring; the channel shows "Call in progress · names · Join" instead. The
  call post carries `props.orca_call`, so people without the plugin still get the link as a DM.
- **Media and documents:** click a thumbnail to view it full size, or a video tile to play it in the
  panel. Large previews load in chunks up to 64 MiB without extra compression. If the server
  has no preview, use **View image** to load the original. Use ← → to browse. PDF and HTML files open
  in an Orca browser tab (View) or in the default app.
- **Composer:** `@mention` and `:emoji:` autocomplete, paste or drop files, Up arrow edits your
  last message, drafts survive restarts. Deleting a message takes a second click on "Delete?".
  "X is typing…" shows in the channel or the thread where they type.
- **Orca:** bind a channel to a worktree, insert branch / `git diff` / terminal output / agent
  status, start an agent in a new worktree from a thread, optional agent finish reports. An agent
  started from a thread answers in that thread with its PR; a Linear issue linked in the thread is
  attached to the worktree and gets the same report as a comment.
- **Notifications:** follow your Mattermost profile and channel settings, respect muted channels.
  A reply in a thread you started, follow or replied in always notifies, also in a muted channel,
  unless that thread is open in the panel. Channel and DM names show in lowercase.
- **Reliable delivery:** the worker reconnects when the socket is silent for 70 s or the Mac
  wakes from sleep. After a gap or an Orca restart it notifies about DMs, mentions and thread
  replies that came in meanwhile (one summary when more than three). An unanswered DM or
  mention repeats until it is read: after 10 min, 30 min, 1 h, then every 2 h; repeats that
  fall due together come as one notification, and none come from 22:00 to 08:00. Reading a
  channel on any device (phone, browser) stops its repeats. Settings → Notification log shows
  what was shown, held or not shown, and why.
- **In Orca:** a new DM, mention or thread reply shows in the status bar for a minute (yellow for
  DMs and mentions); press it to open that message in the panel. After that the item stays yellow
  as "MM ● N waiting" until those DMs and mentions are read; a press opens the oldest one. While the panel shows another
  conversation, the message also slides in as a toast at the top.
  The title says where a message was written (`Alex Kim`, `#release › thread`), the text who wrote
  it and what, without Markdown marks.
  The status bar shows `MM <mentions> · <unread>`, or `MM ◐ <held>` in focus.

See [CONCEPT.md](CONCEPT.md) for the reasoning behind the design.

Icons come from [Lucide](https://lucide.dev). See [third-party notices](THIRD_PARTY_NOTICES.md).

## Access

| Capability | Why |
| :--- | :--- |
| `trusted-worker` | Node.js worker: WebSocket, REST calls, `git diff` in a worktree |
| `storage:own`, `settings:own`, `secrets:own` | Drafts, bindings, settings, session token |
| `notifications:show` | Desktop notifications |
| `workspace:read`, `terminal:read`, `agent:read` | Worktree context, terminal output, agent status, auto-focus |
| `workspace:create`, `agent:launch` | "Task for agent" from a thread |
| `workspace:write` | Open a file from a message in Orca's editor |

## Orca bot mentions

1. Register a bot in Orca on the computer running the plugin. Confirm that
   `orca bot list` shows it locally. This integration requires an Orca version
   with bot automations and run history (tested CLI version 1.4.310).
2. In the Mattermost sidebar select your avatar → **Orca bots**. Choose
   a channel or DM for each bot, or **All channels and DMs**. Select
   **Save bot settings**. Mentions default to **Off** for every account.
   Enable them on one computer only to avoid duplicate answers.
3. Optionally enter comma-separated names under **Aliases**, for example
   `помощник, helper, тест-2`. Save the settings. An initial `@` is optional in
   this field. Use 1–32 letters or digits, with hyphens and underscores allowed
   after the first character. Names are case-insensitive and must be unique
   across local bots. The original name always works when the bot is enabled.
   To remove aliases, clear the field and save. Disabling mentions preserves
   saved aliases. Aliases share the bot's channel setting.
   The sidebar suggests active bots for the current channel or DM. Pick a
   name with a click, Tab or Enter, then type your question. Other clients
   accept the same names but do not get these local suggestions.
4. In any Mattermost client, start a new post or thread reply with the bot's
   name and a question. For a bot named `helper` try `@helper What changed today?`.
   Type the name even if Mattermost does not suggest it. A real Mattermost
   user with the same name may also receive a mention.
5. After the first question, your subsequent messages in that thread go to
   the same bot automatically. This includes quotes and alert cards. Even a
   reply meant for another reader can reach the bot. A leading mention of
   another enabled bot switches the conversation. A message starting with
   an unrelated @name is skipped.
6. Send a standalone `stop`, `стоп` or `не отвечай больше` in the thread
   to stop automatic replies, including pending ones. A quoted command does
   not stop or switch the bot. Previously started work may still run.
   Mention the bot again to resume after a stop, sign-out or disabling it.
   A normal Orca restart restores up to 256 active conversations. When
   upgrading from 0.6.0, a new reply can resume a thread if its root is
   among the last 256 recorded requests and the original bot reply can
   be verified. Old messages are never replayed as new requests.
7. Keep Orca running and connected. The plugin watches live messages sent
   by your account. Other people's posts, edits, webhook posts and offline
   history do not start bots. Each request opens a fresh bot chat. In a reply, the
   plugin includes the original post and excerpts from up to ten previous
   replies, with source links and file names. It does not download file contents.
   If the bot needs more context, it can request one keyword search before
   acting. The plugin starts a second run with up to five matching excerpts
   from the same channel or DM. Only the final answer goes to Mattermost.
   Missing context or search results may require a follow-up question.

The bot can use its tools and connected accounts. Its final answer appears
under **your Mattermost account** in the original thread, labeled with the bot
name. Anyone with access to the conversation can read it. Start in a private
conversation and avoid asking for confidential material.

Orca runs each question manually using a temporary disabled automation. The
plugin waits up to 15 minutes, then removes the automation. If Orca closes
or you sign out, delivery can stop even if the bot keeps working. Check the
bot in Orca before retrying. An interrupted run can leave a disabled
`Mattermost · …` automation behind. Turn off a bot in the same menu to stop
new requests and suppress pending replies. This does not undo work already started.

## Integrations

Select **Setup & Help → Check integrations** to run read-only checks on demand.
Green indicates that the named check passed. Gray shows an unchecked,
unavailable or disabled integration. A CLI sign-in does not guarantee access
to a particular repository, model or team. The project check looks for a
visible Git project and never launches an agent. The calls check uses the
gateway health endpoint and does not start a call. Repeat the check after changes.

| Feature | Setup |
| --- | --- |
| GitHub previews | Install [GitHub CLI](https://cli.github.com/) and run `gh auth login` |
| Issue drafts and summaries | Install [Claude Code](https://code.claude.com/docs/en/setup) and run `claude auth login` |
| GitHub Issues | Enable drafts and confirm the active github.com account with `gh auth status` |
| Linear issues | Enable drafts and connect Linear using `orca linear connect` |
| Agents | Configure your preferred agent and open a Git project in [Orca](https://orca.dev/docs) |
| Browser calls | [Deploy LiveKit, the gateway and browser room](docs/calls.md) |

For Linear, generate a personal key in [Linear API settings](https://linear.app/settings/api).
Use a private file containing only that key and run
`orca linear connect < /path/to/private-key-file`. Keep it out of your
repository and shell history. Remove the file after connecting. Check
`orca linear team list` to confirm which teams are available.

If commands work in a terminal but fail in the panel, check that the tools are
on the Orca worker's PATH. For sign-in failures, check the exact server URL and
whether the server allows password login. Review plugin logs locally and remove
sensitive data before sharing them.

## Development

See [contributing](CONTRIBUTING.md), [security](SECURITY.md) and the
[changelog](CHANGELOG.md). Distributed under the [MIT license](LICENSE).
