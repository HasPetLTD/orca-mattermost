# Work chat inside a coding tool: concept

A copy of the Mattermost client in a sidebar solves "chat is in another window". It does not solve
why work chat hurts. This document lists the pains, the ideas that answer them, and what is built.

## Pains

| # | Pain | What it costs |
| :--- | :--- | :--- |
| 1 | Every ping looks urgent and breaks focus | Lost flow, context switches while agents and builds run |
| 2 | Obligations hide in threads and channels | Unanswered questions, forgotten reviews, "did I reply?" |
| 3 | Catching up after a meeting or a night means reading hundreds of messages | Time, missed decisions |
| 4 | All channels look equally important | Scanning a list of names instead of seeing what happened |
| 5 | Chat text is dead: paths, stack traces, PR links, code | Copy, paste, switch windows, search the repo by hand |
| 6 | Finding an old message or a person is slow | Context lost, questions asked twice |

## Principles

1. **Chat serves the work, not the other way round.** The default screen answers "what needs me",
   not "what channels exist".
2. **Attention is budgeted.** Interruptions are the exception; everything else waits for a break.
3. **Text is live.** Anything that points at code, a PR or a branch is one click away from it.
4. **Machines read first.** A model can read 300 messages so a person reads 5 lines.

## Ideas and decisions

### 1. Inbox: "what needs me" (pain 2, 4) — removed

The home screen started as an inbox: DMs, @mentions and followed thread replies as cards with
reply, open, done and snooze. The DM and mention cards (the *For me* tab) were removed: they did
not work well in practice. Thread cards stay in the
Threads tab. Unanswered DMs and mentions still show as "waiting" in the status bar and repeat as
notifications until read.

Channels are a compact list: one line per channel with the time of the last
message. A preview line under every name was tried and dropped: it made the list hard to scan.

### 2. Catch-up summaries (pain 3)

A channel with many unread messages shows "What did I miss?". The worker sends the unread
messages to the local `claude` CLI (the user's own account, Haiku model, no tools) and shows a short
summary: decisions, questions to me, open items, links. Nothing runs without a click.

### 3. Focus mode (pain 1)

A focus toggle holds desktop notifications. DMs still come through. When focus ends, one digest
notification says what arrived. Focus can turn on automatically while an Orca agent works in the
focused worktree, because that is when a person is reviewing or waiting on output.

### 4. Live developer text (pain 5)

- Code blocks get syntax highlighting.
- `path/to/file.ts:42` opens the file in Orca's editor when it exists in the focused worktree.
- GitHub PR, issue and commit links become chips with title and state (open, merged, closed),
  read through the local `gh` CLI.

### 5. Quick switcher and search (pain 6)

`Cmd+K` jumps to any channel or person and searches messages on the server. Results open in place.

## Status

All seven ideas were built (6 and 7 added later; 7 and most of 1 later removed): inbox with snooze (1), catch-up summaries (2), focus mode with digest and
auto-focus (3), live developer text (4), and the quick switcher with message search (5). They sit on
top of worktree-bound channels, context insertion, "task for agent" and agent finish reports.

### 6. Chat to issues to code (pain 2, 5)

A thread or summary can become GitHub or Linear issues. GitHub receives the selected titles and descriptions. For Linear the model drafts title,
description, assignee, priority and due date; the user picks what to create. Links go back to the
thread. An agent started from that thread gets the issue attached to its worktree, and when it
finishes it answers in the thread with the PR and comments on the issue. Linear ids in chat show
as chips with state.

### 7. Smart inbox (pain 1, 2) — removed

The local model sorted inbox cards into "needs my reply" and "for information" and turned promises
in my own messages into cards when due. It was removed together with the *For me* tab.

## Out of scope for now

Push to phone, voice, calls, writing help. They do not answer the pains above as directly.
