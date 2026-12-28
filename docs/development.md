# Development

Start with `pnpm install` and `pnpm dev:fake` for the web app or `pnpm dev:desktop:fake` for
Electron. [Architecture](architecture.md) covers the domain layout, platform hosts, client and
extension boundaries, and how to add a typed operation.

## Prerequisites

- An Apple Silicon Mac with macOS 26 or newer (the translator uses Apple's Translation framework),
  or Linux (Debian 12+, Ubuntu 22.04+) for everything but the translator and the iPhone app.
- Node 24 (`^24.13.1` in `package.json`) and pnpm 11 via `corepack enable`.
- Full Xcode 26 or newer, selected with `sudo xcode-select -s /Applications/Xcode.app`, to build
  `native/translator`. Without it the app still runs; translation just fails.

## Commands

| Command                                 | What it does                                                                                    |
| --------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm install`                          | Installs dependencies and the git pre-commit hook (formats staged files).                       |
| `pnpm dev[:fake\|:demo]`                | Web app with a local relay for empty and demo runs. Fake runs use the in-process relay.         |
| `pnpm dev:desktop[:fake\|:demo\|:real]` | Vite dev server + main-process watcher + Electron, restarting on main changes.                  |
| `pnpm imap-server [down]`               | A local IMAP server with a seeded mailbox (see [IMAP locally](#imap-locally)).                  |
| `pnpm agents-server [down]`             | Local OpenClaw and Hermes gateways (see [Agent gateways](#agent-gateways)).                     |
| `pnpm dev:mobile:mail[:fake]`           | Builds and opens [Otter Mail](../apps/otter-mail-mobile/README.md) in the iPhone simulator.     |
| `pnpm dev:mobile:agents[:fake]`         | Builds and opens [Otter Agents](../apps/otter-agents-mobile/README.md) in the iPhone simulator. |
| `pnpm licenses:mobile:agents`           | Re-exports Otter Agents' [licenses](#open-source-licenses).                                     |
| `pnpm licenses:mobile:mail`             | Re-exports Otter Mail's [licenses](#open-source-licenses).                                      |
| `pnpm extensions:sync`                  | Regenerates the desktop, web and iPhone extension registries from package manifests.            |
| `pnpm start`                            | Runs the built app unpackaged (`pnpm build` first).                                             |
| `pnpm build`                            | Builds workspace apps including `apps/otter-web/dist` and `apps/otter-desktop/dist-electron`.   |
| `pnpm bench:desktop`                    | Times the built desktop app on a large made-up mailbox (see [Speed](#speed)).                   |
| `pnpm bench:mobile:mail`                | Otter Mail's JavaScript thread on the simulator over 50,000 messages (see [Speed](#speed)).     |
| `pnpm build:translator`                 | Builds the Swift translator helper.                                                             |
| `pnpm build:addons`                     | Builds the Mac's addons: agents' notifications (see below) and the window's Liquid Glass.       |
| `pnpm typecheck`                        | TypeScript for the Node scripts and all workspace packages.                                     |
| `pnpm test`                             | Runs package test suites across the workspace.                                                  |
| `pnpm lint` / `pnpm fmt`                | Oxlint and Oxfmt through Vite+.                                                                 |
| `pnpm dist:desktop:dmg`                 | Unsigned DMG + ZIP for this Mac's architecture in `release/`.                                   |
| `pnpm dist:desktop:deb`                 | The Linux .deb (x64) in `release/`; on Linux.                                                   |

Agents' notifications with the agent's picture (Mac, `native/notifier`) need a Developer ID
signature and an embedded profile, which the dev app lacks: it falls back to Otter's icon. To see
them in dev, run `pnpm build:addons` and set `OTTER_DEV_PROVISIONING_PROFILE` to the "Otter
Desktop Dev Developer ID" profile (for `dev.otterware.mail.dev.desktop`, from the Apple developer
portal): the dev app then takes that id and is signed with the Developer ID identity in your
keychain. macOS asks once whether "Otter (Dev)" may send notifications.

The dev commands pick ports from the worktree path, so several checkouts can run at once. Set
`OTTER_PORT_OFFSET` to choose one yourself. `t3.json` sets up new T3 Code worktrees (install,
then symlinks to the main checkout's `.env.local`, `apps/otter-server/.dev.vars`,
`apps/otter-accounts-server/.dev.vars` and `apps/otter-drive-server/.dev.vars`) and offers the dev
commands, all but `:real`, as scripts. These files are shared, so editing them in a worktree changes the main
checkout's copy too.

## Verifying a change

Run the affected package tests while working, for example `pnpm --filter @otter/client test`.
Before handing off, run the workspace checks and the repository-level tests from the root.

```sh
pnpm typecheck
pnpm lint
pnpm health
pnpm fmt
pnpm test
node --test scripts/architecture.test.ts scripts/privacy.test.ts scripts/extensions.test.ts scripts/extension-catalog.test.ts
```

[Architecture tests](../scripts/architecture.test.ts) check imports, runtime cycles, extension
kits and test doubles. [Registry tests](../scripts/extensions.test.ts) compare the generated
lists with the manifests and each app's dependencies. Run `pnpm extensions:sync` after
[adding or changing an extension](architecture.md#adding-an-extension) and include any
regenerated files with the change. To build an installable package outside this workspace,
follow [the author guide](extension-authoring.md). For an installation smoke test, use the
[permissions walkthrough](extensions.md) on a disposable account in `pnpm dev:desktop:fake`.

Check UI behavior at 1600×1000 in the app. For an iPhone change, build the affected app
and check it in the simulator in light and dark. For a gateway or agent client change, use
the [local gateways](#agent-gateways) for a turn, delivery, approval and relay check.

## Keeping the code healthy

CI refuses a change that makes the code worse in ways a tool can count. `pnpm lint` and
`pnpm health` run the same checks:

| Check                                                    | Limit          | Where                      |
| -------------------------------------------------------- | -------------- | -------------------------- |
| Branches in a function, as Oxlint counts them (`?.` too) | 30             | `vite.config.ts`           |
| `any`, unexplained `@ts-` comments, lint warnings        | none           | `vite.config.ts`           |
| Unused files, exports and dependencies (Knip)            | none           | `knip.jsonc`               |
| Copied code (jscpd)                                      | 0.64% of lines | `.jscpd.json`              |
| Suppressed rules, each with its reason                   | 73             | `scripts/health.test.ts`   |
| Effects awaited or dropped, so never run                 | none           | `scripts/unrun-effects.ts` |

Tests and made-up services are exempt from the branch limit and may use `any`. Limits only come
down: simplify the code rather than raise one.

File length has no limit, on purpose: one makes agents scatter code over tiny files and shims,
which is harder to follow than a long file. The branch limit only catches extremes. Never split a
function just to pass it: if it reads best whole, disable the rule there with the reason, which
doesn't count as a suppression.

Unused code can be a clue, so check whether something
should have called it before deleting it.

`pnpm hotspots` ranks files by how much they branch times how often they changed lately. It isn't a
check: it says where complexity costs the most.

Two agents run on a schedule in T3 Code. Each week the [`maintain`](../.agents/skills/maintain/SKILL.md)
skill fixes at most one thing and opens a pull request for it. Each month
[`review-architecture`](../.agents/skills/review-architecture/SKILL.md) proposes changes and makes none.

## What a dev run opens on

Each dev command is an app and what it opens on: `pnpm dev` for the web app, `pnpm dev:desktop`
for the desktop app, and a suffix for the data.

| Data     | Web             | Desktop                 | What it is                                                                                                                                      |
| -------- | --------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Empty    | `pnpm dev`      | `pnpm dev:desktop`      | A new sandbox with nothing in it. Add what you need.                                                                                            |
| Made-up  | `pnpm dev:fake` | `pnpm dev:desktop:fake` | Made-up mailboxes from pretend services: no accounts, no network ([Made-up mailbox](#made-up-mailbox)). Build and test here.                    |
| Demo     | `pnpm dev:demo` | `pnpm dev:desktop:demo` | The real demo accounts made for development, signed in ([Demo mailboxes](#demo-mailboxes)). For checks against real Google, Microsoft and IMAP. |
| Your own | —               | `pnpm dev:desktop:real` | A copy of your installed app, signed in to your mail ([Your own data](#your-own-data)). Only when you mean to.                                  |

The kinds are defined once, in `packages/contracts/src/dev-data.ts`. `scripts/dev-runner.ts` runs
the processes, `scripts/dev-data.ts` gets each kind ready, and `scripts/installed-app.ts` copies
the installed app for `:real`. The desktop app keeps each kind in a home of its own
([Data homes](#data-homes)), so they never mix; `--reset` starts one over.

## Linux

What differs between macOS and Linux lives in `apps/otter-desktop/src/os` (`HostOS`); a new
OS-specific behavior goes there, with a method on the interface both implement, rather than a
`process.platform` check elsewhere. `pnpm dev:desktop` and `pnpm start` run on Linux as on a
Mac. Saving sign-ins requires GNOME Keyring or KWallet. Run under GNOME or KDE, or set
`XDG_CURRENT_DESKTOP=GNOME` with gnome-keyring running.

## Data homes

Like T3 Code, data lives under a home, `~/.otter` (or `OTTER_HOME`), with one state
directory per kind of run, so development never shares a database with the installed app:

| Run                                                    | State directory                                                                         |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Installed app                                          | `~/.otter/userdata`                                                                     |
| `pnpm dev:desktop` / `pnpm start` in the main checkout | `~/.otter/dev`                                                                          |
| `pnpm dev:desktop` / `pnpm start` in a linked worktree | `<worktree>/.otter/userdata` (gitignored)                                               |
| `pnpm dev:desktop:<kind>` (fake, demo, real)           | `<worktree>/.otter/<kind>/userdata`, or `~/.otter/<kind>/userdata` in the main checkout |
| `pnpm dev:desktop[:<kind>] --home <dir>`               | `<dir>/userdata`                                                                        |

`--home` wins over the worktree default, which wins over an ambient `OTTER_HOME`: an
inherited variable pointing at `~/.otter` would otherwise put a branch on the installed
app's database, and the dev runner refuses the installed app's home outright. The rules live in
`apps/otter-desktop/src/paths.ts`, `apps/otter-desktop/scripts/dev-home.mjs` and `scripts/dev-data.ts`. Before the rename to Otter the home was `~/.otter-mail`
(`<worktree>/.otter-mail`, `OTTER_MAIL_HOME`): where one exists it stays the home, never moved
(Claude files its chats under the workspace's real path).

A state directory holds the mail cache (`mail-cache.db`), accounts, Google tokens
(`google-tokens.json`, encrypted with a Keychain key), settings, keybindings, Chromium's
profile in `chromium/` and logs in `logs/main.log`. Delete it to start fresh.

- Each state directory signs in to its accounts separately. Dev runs are named "Otter (Dev)" and
  never touch the Keychain: they run on Chromium's mock keychain (`--use-mock-keychain`,
  `apps/otter-desktop/scripts/dev-electron.mjs`), a fixed key, so no worktree asks for your password and
  they can't read the installed app's tokens. A secret sealed under another key (a home from
  before, another Mac's) reads as missing, and its sign-in asks again. `:real` is the exception
  (below).
- Renderer logs are in the DevTools console (View → Toggle Developer Tools).

## Demo mailboxes

`pnpm dev:demo` (the web app) and `pnpm dev:desktop:demo` (the desktop app) open on real mailboxes
made for development, already added, past the setup: the dedicated `otterware.demo@gmail.com`
Google account (synthetic mail, contacts and calendar events), a dedicated Outlook (Microsoft)
account set up the same way, and the local IMAP server's
`me@otter.test` ([IMAP locally](#imap-locally), started for you; it needs Docker). They keep their
own data, apart from the mailboxes you develop with: the Mac app in a `demo/` data home, the web
app in its own OPFS storage (`.otter-mail-dev-demo`, `dev-demo-files/`), signed in to an Otter
account of the demo's address on the local relay.

One variable in the main checkout's ignored `.env.local` holds them, a JSON list
(`packages/contracts/src/demo.ts`):

```dotenv
OTTER_DEMO_MAILBOXES='[{"provider":"gmail","email":"otterware.demo@gmail.com","password":"…","refreshTokens":{}},{"provider":"outlook","email":"…@outlook.com","password":"…","refreshTokens":{}}]'
```

Once per machine, `pnpm dev:desktop:demo --login` and `pnpm dev:demo --login` sign the Gmail
mailbox in to Google (Google's page, in your browser; the password is there) and save each
sign-in in the list, one per OAuth client: the Mac app's, and the relay's web client, which comes
back to `http://localhost:8787/v1/gmail/callback` (so no other `pnpm dev` may hold that port
then). The Outlook mailbox signs in to Microsoft the same way: the Mac app's public client
(`OTTER_MICROSOFT_CLIENT_ID` in `.env.local`), and the relay's web client
(`MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET` in `apps/otter-server/.dev.vars`), coming back to
`http://localhost:8787/v1/outlook/callback`, which the app registration must list. Microsoft's
sign-ins lapse after 90 days unused: `--login` again then. `--login` signs in the mailboxes that
have no sign-in for that app yet, or every one when none is missing. Copying `.env.local` to another machine
brings them along. An IMAP entry is
`{"provider":"imap","email","password","imap":{"host","port","security"},"smtp":{…}}`.

How they get in, in development only:

- The dev runner reads the list, adds the local IMAP server's mailbox and hands it to the app as
  `OTTER_DEMO_MAILBOXES`.
- Core's `addDemoMailboxes` adds those the app doesn't have yet before the windows ask for any.
  The Mac app refreshes the saved Google (or Microsoft) sign-in itself; the web app has the local
  relay seal it, as its sign-in popup would.
- The web app gets the list from its Vite dev server (`/__dev/demo-mailboxes`), never a build.
  The local relay runs with `DEV_DEMO=true` (never in `wrangler.jsonc`), which opens
  `/v1/dev/session` (an Otter session for an address, without Google), `/v1/dev/gmail` and
  `/v1/dev/outlook`.

New T3 worktrees symlink `.env.local` during setup; the dev runner falls back to the main
checkout's (the parent of `git rev-parse --path-format=absolute --git-common-dir`). Keep the
password and sign-ins out of commits, logs, screenshots and app bundles, and never give them a
`VITE_` prefix. Preserve the seeded reviewer data, and send test mail only to
`otterware.demo@gmail.com` itself (or between it and the Outlook demo mailbox); the fixtures'
`otter.example` addresses are fictional.

## Google sign-in

The desktop app's [loopback sign-in](../apps/otter-desktop/src/services/loopback-sign-in.ts)
serves Google and Microsoft OAuth. Google uses PKCE and a loopback redirect (`127.0.0.1`) with the
"Desktop app" OAuth client of the `otterware` Google Cloud project. The client ID and secret are
baked in at build time and never committed: copy `.env.example` to `.env.local` and fill them in
(Credentials: https://console.cloud.google.com/auth/clients?project=otterware). The same
`OTTER_GOOGLE_CLIENT_ID` / `OTTER_GOOGLE_CLIENT_SECRET` variables override the baked-in
values at runtime.

Outlook mailboxes sign in the same way (`apps/otter-desktop/src/services/microsoft-oauth.ts`), with a
public client of an Azure app registration: no secret, PKCE, and a loopback redirect on
`http://localhost` (any port, under "Mobile and desktop applications"; "Allow public client
flows" on). Its Application (client) ID is `OTTER_MICROSOFT_CLIENT_ID`, baked in and
overridable like Google's; without one the app doesn't offer Outlook. The web app signs in to
Outlook through the relay instead.

Desktop and web share [mailbox token handling](../packages/runtime/src/connections/oauth-tokens.ts).
Desktop stores credentials through [oauth-file.ts](../apps/otter-desktop/src/services/oauth-file.ts).
The browser's [mail-oauth.ts](../apps/otter-web/src/web/mail-oauth.ts) exchanges sealed tokens
through the relay. On iPhone, [mail-auth.ts](../packages/mobile/src/mail-auth.ts) coordinates
staged sign-in with [MailAuth.swift](../packages/mobile/ios/MailAuth.swift). Keep an authorization
bound to its original account until the credentials and mailbox metadata are committed.

To sign in to the Otter account, a desktop app with a Gmail mailbox can prove identity with a
fresh Google ID token. Otherwise it opens the Google browser flow with identity scopes only.
`OTTER_RELAY_URL` points the app at another relay (e.g. `http://127.0.0.1:8787` for
`pnpm --filter @otter/otter-server dev`).

See [Google verification](google-verification.md) for the consent screen and scope review.
The home page, privacy policy and terms live on https://otterware.app/mail/ (`apps/website`).
The Release workflow deploys the web app (`apps/otter-web-server`) with each nightly and
stable release. See the [runbook](runbook.md).

## The web app

The browser runs the same renderer. One tab hosts core in a Web Worker
(`apps/otter-web/src/web/`) and holds the lock for the site's SQLite cache. Another tab can
take over when the host closes. When testing an upgrade, reload all open tabs if the app asks
you to. A tab using the old completion protocol gets a reload error before the worker starts
the operation. Mail submission also requires both tabs to understand uncertain delivery.

For local sign-in, `pnpm dev` applies local D1 migrations and starts a relay beside the app.
Add these values to `apps/otter-server/.dev.vars` if missing. Preserve any existing values,
especially in a worktree where the file may be shared.

```dotenv
BETTER_AUTH_SECRET=<long local secret>
GOOGLE_GMAIL_CLIENT_SECRET=<local OAuth client secret>
```

With the default ports, `pnpm dev` serves the app at http://localhost:5833 and the relay at
http://localhost:8787. `pnpm dev:fake` needs neither secret.

Signing in with Google locally uses the web OAuth client from `wrangler.jsonc`, whose redirect
URIs include `http://localhost:8787/...`, so it works in the main checkout (worktrees' relays sit
on another port). The browser's data (the mail
cache and files) lives in the site's OPFS storage: clear site data to start fresh.

## IMAP locally

`pnpm imap-server` (Docker) runs a mail server on this machine to add as an IMAP mailbox:
Dovecot, as in core's protocol tests, with special-use folders and a few seeded threads for
`me@otter.test`, and Mailpit catching what it sends (http://localhost:8025). It prints the
settings to enter: password `pass`, IMAP on `localhost` port 31993 (TLS), SMTP on 31465 (TLS).
`pnpm imap-server down` stops it and drops its mail: the next run starts from the seed again.

Both apps verify certificates, so the server's comes from a dev CA made once in
`~/.otter/dev-mail/`, shared by every checkout (one server serves them all). The dev runner
trusts it when it exists, and only there:

- `pnpm dev`: the web app's TLS (`apps/otter-web/src/web/tls.ts`) adds it to Mozilla's roots through
  `VITE_DEV_MAIL_CA`, read in dev builds only. The local relay runs with
  `TUNNEL_ALLOW_PRIVATE=true`, which lets its tunnel reach `localhost` and any port; the
  production relay (`wrangler.jsonc`) never sets it and allows only mail ports on public hosts.
- `pnpm dev:desktop`: `NODE_EXTRA_CA_CERTS`, which the desktop app's backend process honors.

The web app still needs an Otter account to open the tunnel (sign in as usual). Delete
`~/.otter/dev-mail/` and rerun `pnpm imap-server` for a new CA.

## Agent gateways

`pnpm agents-server` starts a real OpenClaw gateway and a real Hermes gateway in Docker, each
running the Otter plugin from this checkout (`extensions/openclaw/gateway`,
`extensions/hermes/gateway`), so a plugin change is tested without publishing it or touching a
gateway someone uses. Name one to start only that: `pnpm agents-server openclaw`.

`pnpm dev:demo --agents openclaw,hermes` (or `dev:desktop:demo`) starts the ones it names and
opens the app already connected to them, then stops the checkout's gateways when the run ends.
Without `--agents` a run starts none: OpenClaw takes over a gigabyte of memory and about
half a minute to start (several minutes on the first start or during a gateway migration).

`pnpm dev:fake --agents openclaw,hermes` (or `dev:desktop:fake`) does the same over the
[made-up account](#made-up-mailbox), with no sign-in: the agents are real, connected to the
gateways (the made-up OpenClaw and Hermes agents are pointed at them), and everything else stays
made up. Otter Agents on Expo does it in the simulator, with the gateways already up:
`EXPO_PUBLIC_OTTER_AGENTS="$(pnpm -s agents-server json)" pnpm dev:mobile:agents:fake`
(`json` prints where the checkout's running gateways are, with their key; Metro builds it into the
development bundle).

- **A pair per checkout.** Each checkout has its own containers, data and ports (OpenClaw on
  41000 and Hermes on 45000, plus the checkout's port offset), so two worktrees test two versions
  of a plugin at the same time. Both listen on 127.0.0.1 only, behind a key made once for this
  computer (`dev-agents-key` in `~/.otter`), as a web page can reach a port on localhost.
  A checkout's dev runs share its pair: ending one stops the gateways for the others.
- **The web app pairs with OpenClaw once.** The desktop app connects by itself. OpenClaw never
  pairs a browser without asking, so the web app's first connection waits: run
  `pnpm agents-server approve` and reload the page.
- **A plugin change needs a restart.** Run the command, or the dev run, again: it restarts the
  gateways, which load the plugins as they are now. The gateways' own versions are pinned in
  `scripts/agents-server/compose.yaml`; raise them with the plugins.
- **They run on your Codex sign-in.** Sign in once with `codex login`. Each start gives the
  gateways Codex's current access token and never its refresh token: Codex on this computer
  stays the only one that renews the sign-in, as a second holder of the refresh token would
  rotate it and sign the other out. The token lasts some days; when a gateway says it has run
  out, start `codex` once and run the command again. What the gateways do counts against your
  ChatGPT plan. OpenClaw's calls (Talk with OpenClaw in a chat) use the same sign-in, with
  OpenAI's GPT-Live voice.

### Verifying a delivery

Use `pnpm dev:desktop:fake --agents openclaw,hermes` and disposable local gateway data. Send a
turn from an Otter chat and check its reply. The gateways start without a relay. To check the
pointers they send, run this temporary recorder on the Docker host with fake data only.

```sh
node <<'JS'
require("node:http").createServer((request, response) => {
  if (request.method !== "POST" || request.url !== "/channel/v1/pointers" ||
      request.headers.authorization !== "Bearer otter_ch_dev") {
    return response.writeHead(404).end()
  }
  let body = ""
  request.setEncoding("utf8")
  request.on("data", chunk => { body += chunk })
  request.on("end", () => {
    try {
      const { kind, sessionKey } = JSON.parse(body)
      console.log(request.url, kind, sessionKey)
      response.writeHead(202).end()
    } catch {
      response.writeHead(400).end()
    }
  })
}).listen(48787)
JS
```

Use `docker ps` to identify this checkout's containers. Record any existing relay settings
before changing them. In the OpenClaw container, run the following from `/app`. Use a recorder
address reachable from the container. Docker Desktop exposes the host as `host.docker.internal`.

```sh
node openclaw.mjs config set channels.otter.relayUrl http://host.docker.internal:48787
node openclaw.mjs config set channels.otter.token otter_ch_dev
```

Once the gateway has reloaded, send the delivery.

```sh
node openclaw.mjs gateway call send --params "$(node -p 'JSON.stringify({
  channel: "otter",
  to: "chat:new",
  message: "Local delivery check",
  idempotencyKey: crypto.randomUUID()
})')"
```

Each new delivery needs a fresh `idempotencyKey`. Check for a recorder line like
`/channel/v1/pointers message agent:main:otter-mail:<id>`. The OpenClaw channel gets the recipient's key from the committed
transcript. The CLI's `message send` skips transcript creation, so it cannot exercise this path.

The recorder acknowledges the pointer and stops there. To test receipt in the fake desktop
app, replay that pointer in the renderer's DevTools console using the recorded session key.
Check that the chat contains the delivery once and has the same key.

```js
window.desktopBridge.rpc(
  {
    _tag: "Request",
    id: Date.now(),
    tag: "agent:delivered",
    headers: [],
    payload: {
      kind: "message",
      sessionKey: "agent:main:otter-mail:<id>",
    },
  },
  console.log,
);
```

To finish a run in an existing Otter chat, use `node openclaw.mjs agent --session-key
agent:main:otter-mail:<id> --message …` with its actual key. To title it, use
`node openclaw.mjs gateway call sessions.patch --params '{"key":"…","label":"…"}'`.

For Hermes, pass the recorder settings just for this delivery. Run this on the Docker host,
replacing `<container>` with the checkout's Hermes container. Check the pointer and the
chat after the app polls the gateway.

```sh
docker exec -e OTTER_RELAY_URL=http://host.docker.internal:48787 \
  -e OTTER_CHANNEL_TOKEN=otter_ch_dev <container> hermes send -t otter:new "Local delivery check"
```

### Checking tool approvals

Only on a disposable local OpenClaw gateway attached to the fake app, record the previous
`commands.ownerAllowFrom` setting and temporarily set it to `["otter:owner"]` for a supervised
tool check. Ask the agent to perform a harmless action against a made-up fixture that requires
approval. Deny it and verify nothing changed. Repeat, approve it and verify the result once.
Restore the previous setting immediately afterwards. If it was absent, run
`node openclaw.mjs config unset commands.ownerAllowFrom`. Leave shared and personal gateways
untouched.

Restore the previous relay settings too. Unset the temporary `channels.otter.relayUrl` and
`channels.otter.token` with `node openclaw.mjs config unset <key>` if they were absent, then
stop the recorder.

`pnpm agents-server down` removes the checkout's containers. Use
`pnpm agents-server down --volumes` only when intentionally discarding the checkout's
gateway chats and settings.

## Made-up mailbox

`pnpm dev:fake` (the web app, alone, with `VITE_DEMO=1`) and `pnpm dev:desktop:fake` open on
made-up mail without live Google, Microsoft or Otter accounts. The backend (the web app's Worker,
the desktop app's backend process) puts [pretend services](../packages/core/src/fake) in front
of `fetch`. They include Gmail with Calendar, Outlook, Drive, Todoist and the relay. The two
Gmail mailboxes, "Personal" (`demo@otter.example`) and "Work" (`sam@acme.example`), have a few weeks
of threads, newsletters with unsubscribe links, attachments, calendar invitations, drafts, spam
and trash, and plenty of non-ASCII names. Use it to build and test without your own accounts.

- Archiving, labels, stars, trash, sending and drafts change the pretend mailbox and go into its
  history feed, so sync behaves as it does against Gmail. Search knows the common operators
  (`in:`, `is:`, `label:`, `category:`, `from:`, `has:attachment`, …) plus free text.
- A pretend relay signs it in to a made-up Otter account (Robin, `demo@otter.example`) with four
  agents and ten chats (`fake/chats.ts`, the iPhone Agents demo's): steps, a table and code, a
  failed turn, a snoozed and a settled chat. Every kind of agent answers from a script
  (`fake/agent.ts`): "ask" or "plan" asks questions, "send", "run" or "approve" asks before a step,
  "fail" fails. Their scheduled tasks (`fake/schedules.ts`) have a history and include failing,
  paused and built-in ones; they start over with the app.
- Calendar RSVPs go out as email replies (no calendar); avatars fall back to initials; signing in
  to a real Otter account and devices are unavailable.
- On the web it keeps its own storage (OPFS `.otter-mail-demo` and `demo-files/`, lock and
  channel `otter-mail-demo`), apart from real mail on the same origin; add `?reset-demo` to the
  address to start over (close other tabs of it first). The desktop app keeps it in its `fake/`
  home; `--reset` starts it over.
- Real builds leave all of it out: `__DEMO__` is `false` unless `VITE_DEMO=1`, and a packaged
  desktop app ignores `OTTER_DEV_DATA`.

## Your own data

`pnpm dev:desktop:real` runs the desktop app on a copy of the one installed on this computer
(`scripts/installed-app.ts`), set up as you have it: your mailboxes and calendars signed in,
your settings, agents and their connections, chats and Otter Drive. It's for reproducing
what only your data shows. Use it only when you mean to, and when an agent works in it, only
because you asked: it reads and changes your real mail.

- The first run copies the installed app's data into the `real/` home; `--reset` copies it again.
  Nothing is ever written back to the installed app.
- Your Otter account stays behind (its session is dropped from the copied secrets), so nothing
  syncs to the account or your other devices. So do the browser's profile, caches, logs, the
  scheduled sends (the installed app sends them), its push watches and launch at login.
- The sign-ins are sealed under the installed app's Keychain key, so this run uses that key
  (`OTTER_DEV_DATA=real`, `apps/otter-desktop/src/paths.ts`): macOS asks to let "Otter (Dev)" use
  "Otter Mail Safe Storage", again for each checkout, as each runs its own ad hoc signed copy. They only refresh with the OAuth clients that made
  them, so the run uses the installed app's, read from its bundle.
- Sending, deleting, archiving, unsubscribing and RSVPs reach your real mailboxes and the people
  in them, as in the installed app.

`pnpm --filter @otter/otter-web-server build` assembles the deployable site (the web app) in
`apps/otter-web-server/dist`.

## Speed

`pnpm bench:desktop` (after `pnpm build`) launches the built desktop app on the made-up
mailboxes, with 5,000 messages cached (`--messages`), and prints the median of its launches
(`--runs`): launch to the window and to mail on screen, opening a message, switching folders,
searching, scrolling the list, Calendar, Agents, memory. `--loaded` reopens everything a day's
use leaves open: the browser split with three tabs (real sites require network access) and the
agent panel. `--json` keeps every run. Compare a change with `main` by
running it in both checkouts. Set `OTTER_BENCH_HOME` to keep its data home between runs.

`pnpm bench:mobile:mail` builds Otter Mail for iPhone as a simulator Release over a
50,000-message fake Gmail mailbox, runs it on its own simulator (`--device` picks another) and
prints how long its JavaScript thread was held while the list scrolled itself: through the
first sync, and through a replay of 200 changes after it. The gate for both is a longest block of
50 ms or less and a 95th percentile of 16 ms or less; the time to the first row is
informational. What it prints, and doing it by hand: `apps/otter-mail-mobile/README.md#benchmark`.

## CI

A pull request runs `.github/workflows/ci.yml`: its `Changes` job inspects the PR's changed
paths via the GitHub API (~2s) and runs only the jobs that the PR can affect—`Lint` always,
plus `Typecheck`, `Test`, `Test (core)`, `Test (relay)`, `Test (accounts)`, `Mobile licenses`,
`Build`, the translator Swift build, the Hermes plugin tests, and unsigned desktop packaging when
their inputs changed. The lint, typecheck, test and mobile license jobs live in
`.github/workflows/checks.yml`, which a release runs too.

The iPhone apps' TypeScript, lint, tests and license manifests run on Linux in PR CI; full
Xcode simulator builds are opt-in via manual dispatch (`gh workflow run ci.yml --ref <branch>
-f ios=true`), and TestFlight archives run in the Release workflow. That keeps PR CI around a
minute instead of waiting on 25–30 minute macOS builds.

Typecheck and tests run through `vp run --cache`: Vite+ records every file a package's task
reads, and replays the result while none has changed. So a change reruns only the packages it
reaches (through imports, not only its own folder), and the slow suites (the relay's, and core's
against real mail servers in Docker) run when something they read changed. Only passing results
are kept. The cache lives in GitHub's cache (`vite-task-…`), apart for each lockfile; a pull
request starts from `main`'s and adds its own. A stable release replays nothing.

To run everything from scratch, delete the caches (`gh cache list --key vite-task-`, then
`gh cache delete`); locally, the same commands without `--cache` never replay.

The jobs set up through `.github/actions/setup`, which caches the installed `node_modules`
whole (`node-modules-…`, for each lockfile): only the first job after a dependency change
installs.

## Open-source licenses

What Otter is built on is listed in the app with its licenses (Settings → General → About; Settings
on the iPhone), and credited in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). The list is
generated (`scripts/lib/third-party-licenses.ts`, T3 Code's):

- The web build writes `third-party-licenses.json` beside `index.html`, for the web and the
  desktop app: every installed production dependency of `apps/otter-web` and `apps/otter-desktop`, through
  the workspace packages they use, with the license text its package ships. The dev server
  answers the same path.
- `pnpm licenses:mobile:agents` and `pnpm licenses:mobile:mail` write each Expo app's
  `src/settings/licenses.json`. The script reads source maps from both the iOS bundle and embedded
  DOM components, including the HTML message viewer. It also collects native packages that Expo
  autolinks into a Release build. It takes about 15
  seconds. CI's Mobile licenses job runs both apps in parallel with `--check` when mobile code,
  dependencies or the license config change, failing while a committed list is stale:
  run it again after a dependency, an import of a new package or the config changes.

`third-party-licenses.config.json` holds what a package can't say for itself:

- `customNotices`: what didn't come from npm, such as code ported from another project, a font,
  an image, a Swift package. `bundles` says which apps list it (`web`, `desktop`, `mail-mobile`,
  `agents-mobile`). Give it `generatedNotices` (an SPDX license id, with `copyrights` and a
  `preamble`) or a `noticeFile`. The libraries an Expo app's native code carries that npm doesn't
  name (React Native's prebuilt dependencies, Hermes, SQLite, expo-image's decoders) are here,
  their license files in `third-party-licenses/native/`, taken from each library's repository at
  the version the app builds.
- `packageOverrides`: a package whose archive has no license file. The build fails on one and
  names it; add its license and copyright line here.

License texts come from the SPDX templates in `third-party-licenses/spdx/`, committed so a build
never fetches them. After naming a license that has no template yet, run `pnpm licenses:sync`
and commit the file it downloads.
