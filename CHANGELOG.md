# Changelog

## 0.7.0 (2026-12-18)

- Continue a bot conversation in the same thread without repeating its name. Send `stop` or `стоп` to end automatic replies.
- Pass quoted messages and alert cards to the bot as context.
- Restore active conversations after an Orca restart and recognize eligible threads from 0.6.0.

## 0.6.0 (2026-12-16)

- Give mentioned bots the original post, earlier replies, links and file names.
- Allow one bot-requested search for more context in the same channel or DM.
- Show outfits from the local Orca installation on mascot avatars.

## 0.5.0 (2026-12-16)

- Suggest enabled Orca bots and their aliases, including Cyrillic, at the start of sidebar posts and replies.
- Show local bot pictures in suggestions, settings and replies, with colored initials as a fallback.

## 0.4.1 (2026-12-16)

- Show compact agent reports and labeled bot replies in the sidebar.
- Highlight Cyrillic mentions and simplify thread links.

## 0.4.0 (2026-12-16)

- Set multiple case-insensitive aliases for local Orca bots, including Cyrillic names.
  Existing names and channel settings continue to work.

## 0.3.0 (2026-12-16)

- Opt in to local Orca bot mentions from any Mattermost client. Choose a
  conversation or all channels and DMs, and receive the reply in the source thread.

## 0.2.0 (2026-12-15)

- Open Setup & Help from sign-in or settings to find documentation and check integrations.
- Add a standalone browser calls gateway, room UI and self-hosting guide.
  Calls remain optional. No new Orca permissions are required.

## 0.1.1 (2026-12-15)

- Add three screenshots to the Orca directory showing a thread, a GitHub issue draft and agent setup.
- Update the listing description. Plugin behavior and permissions are unchanged.

## 0.1.0 (2026-12-15)

First public release of Mattermost for Orca.

- Channels, threads, mentions, focus mode, files and worktree integration.
- Review issues from a conversation and choose GitHub or Linear.
- No default server or calls service. Calls need an explicitly trusted gateway.
- Keep drafts, pins, worktree bindings and notifications separate for each account.
- View image previews up to 64 MiB in the sidebar with an original file fallback.
