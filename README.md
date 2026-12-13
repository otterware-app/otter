<p align="center">
  <img src="assets/prod/otter-macos-1024.png" width="128" height="128" alt="" />
</p>

<h1 align="center">Otter</h1>

<p align="center">
  <b>Your daily work, with your agents.</b><br />
  Mail, calendar, files and tasks in one calm app, and the agents you already use working right
  beside you. On the Mac, Linux, the web and the iPhone.
</p>

<p align="center">
  <a href="https://otterware.app">otterware.app</a> ·
  <a href="https://github.com/otterware-app/otter/releases/latest">Download</a> ·
  <a href="https://otter.otterware.app">Open in your browser</a> ·
  <a href="https://otterware.app/mail/changelog/">Changelog</a>
</p>

Choose the **modules** you use in Settings. Add **connections** to the services you already
work with, and bring your own **agents**. Try early features in **Settings → Labs**.

| Area        | In Otter                                                                                |
| ----------- | --------------------------------------------------------------------------------------- |
| Modules     | Mail, Calendar, Drive, Browser (desktop) and Agents                                     |
| Connections | Gmail, Outlook, IMAP, Google Calendar, Todoist, Otter Drive, OpenClaw, Hermes and varys |
| Agents      | Claude Code, Codex, OpenClaw, Hermes, varys and other local agents through MCP          |

## Modules

**Mail** brings Gmail, Outlook and IMAP together in a local cache, with keyboard shortcuts throughout.

- Several mailboxes side by side, with Gmail labels, Outlook folders and categories, and custom
  mailboxes that combine several of them (a Combined inbox, or Work from three accounts)
- A local SQLite cache with full-text search, so mail opens instantly and works offline
- New mail the moment it lands, with notifications, a Dock unread badge, and iPhone alerts for
  verified arrivals (previews fetched on the phone)
- Send later, snooze, undo send, one-click unsubscribe, sign-in codes copied in a click
- On-device translation (Apple Translation on the Mac, Chrome's built-in translator on the web;
  nothing leaves your device)
- Turn an email into a Todoist task in a keystroke, with a link back to the conversation
- Edit keyboard shortcuts in Settings

**Calendar** shows Google and Outlook calendars together by day, week or month. Draw, drag
and resize events, see teammates' calendars alongside yours, reply to invitations and join
Meet, Teams, Zoom and Webex calls.

**Drive** keeps versioned documents for you and your agents. Save an attachment straight from
an email, preview or edit a document, revisit previous versions and share it. [Otter Drive](https://otterware.app/drive/)
also runs at [drive.otterware.app](https://drive.otterware.app) and has an
[`otterdrive` CLI](apps/otter-drive-cli).

**Browser** opens links beside your mail or chat on desktop. Move a page into the full
Browser module, pin tabs and use Chrome Web Store extensions such as 1Password.

## Agents

Bring your own. Otter is where you see them, answer them and hand them work.

- Claude Code and Codex on your Mac, OpenClaw and Hermes on your own gateway, and your varys agent
- A chat over the mail in front of you (⌘E), or a workspace with everything it read and made in
  tabs; chats follow your Otter account to every device
- Otter's tools for mail, calendar and themes, asking before anything it can't undo
- Otter's tools for any other agent on your Mac (Cursor, a terminal's Claude Code, …) over MCP,
  with a read-only, safe or full-access token
- **Scheduled** shows what your agents run on a schedule. Choose when a task runs and where
  its results go, pause it or see which runs need attention.

## Desktop app and web app

The desktop and web apps share a renderer and backend. Features depend on the platform and
mail provider. See [the full feature list](docs/features.md) for Linux and iPhone support.
Mac releases support Apple Silicon Macs (arm64).

| Feature                                                       | Mac app                                     | Web app in Chrome                              | Web app in other browsers                      |
| ------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------- | ---------------------------------------------- |
| Several mailboxes, labels, custom mailboxes across them       | ✓                                           | ✓                                              | ✓                                              |
| Read, search, compose, drafts, attachments                    | ✓                                           | ✓                                              | ✓                                              |
| Calendar invitations answered in place, one-click unsubscribe | ✓                                           | ✓                                              | ✓                                              |
| Local cache                                                   | ✓ every message, readable offline           | ✓ lists and opened messages, in the browser    | ✓ lists and opened messages, in the browser    |
| New mail in seconds (Gmail push)                              | ✓ also with the window closed               | ✓ while a tab is open                          | ✓ while a tab is open                          |
| New-mail notifications                                        | ✓                                           | ✓ while a tab is open (browser permission)     | ✓ while a tab is open (browser permission)     |
| Unread badge                                                  | Dock                                        | Tab title (and the app badge, where supported) | Tab title (and the app badge, where supported) |
| Otter account: mailboxes on every device, device list         | Optional                                    | Required (it keeps the Gmail sign-ins alive)   | Required (it keeps the Gmail sign-ins alive)   |
| Settings, mailboxes, theme, agent settings on every device    | With an Otter account                       | ✓                                              | ✓                                              |
| Signatures, kept in Gmail                                     | ✓                                           | ✓                                              | ✓                                              |
| Gmail sign-in                                                 | Tokens stay on your Mac                     | Through our relay (tokens pass, never stored)  | Through our relay (tokens pass, never stored)  |
| Keyboard shortcuts, edited in Settings                        | ✓                                           | ✓                                              | ✓                                              |
| Launch at login                                               | ✓                                           | –                                              | –                                              |
| Default mail app (mailto: links)                              | ✓                                           | –                                              | –                                              |
| On-device translation                                         | ✓ Apple Translation                         | ✓ Chrome's built-in translator                 | –                                              |
| Agents                                                        | Claude Code, Codex, Hermes, OpenClaw, varys | Hermes, OpenClaw, varys                        | Hermes, OpenClaw, varys                        |
| Drag attachments out to Finder                                | ✓                                           | –                                              | –                                              |
| Updates                                                       | Automatic                                   | Always the latest                              | Always the latest                              |

## Install

On iPhone, [Otter Agents](apps/otter-agents-mobile/README.md) brings your chats and Scheduled
with you. [Otter Mail](apps/otter-mail-mobile/README.md) supports background notifications after
you connect each mailbox in Settings. Gmail and Outlook request separate limited permissions.
IMAP asks to store its password securely. The phone fetches message content directly for previews.

Download the latest DMG (Mac) or .deb (Debian, Ubuntu: `sudo apt install ./Otter-*.deb`)
from [Releases](https://github.com/otterware-app/otter/releases).
Installed apps update themselves from the same page. Or open
[otter.otterware.app](https://otter.otterware.app) in your browser.

## Develop

```sh
corepack enable
pnpm install
pnpm dev:fake
```

With Node 24, this starts a local web app with made-up mailboxes, agents and chats. Use
`pnpm dev:desktop:fake` for the desktop app. See [development](docs/development.md) for the
full setup, [architecture](docs/architecture.md) for where a change belongs and
[releases](docs/release.md) for how builds ship. Mail, Calendar, Browser and Agents live beside
their views and tests in [extensions](extensions). Most features belong inside an existing
product. For a new integration, try the [standalone example](examples/linear-extension)
and the [author guide](docs/extension-authoring.md). See
[installing extensions](docs/extensions.md) for permissions and available hosts.

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Acknowledgements

Otter's agents owe the most to [T3 Code](https://github.com/pingdotgg/t3code), by the T3 team
(T3 Tools Inc.). Otter's Agents, with Otter Agents on the iPhone, are modelled closely on it: T3 Code for the agents that do the rest of your work. The
chats, their queue, search and layout are our code written after theirs; the color themes and
their editor are ported from it. We'd rather follow what they got right than invent something
worse. Otter is not affiliated with or endorsed by T3 Tools.

What Otter includes from T3 Code and others, with their licenses, is in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE). Code from other projects keeps its own license:
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
