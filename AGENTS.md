# Otter

Otter is your daily work, with your agents: mail, calendar, files and tasks in one calm app,
and the user's own agents working across them. An Electron app for macOS and Linux (Debian and
Ubuntu, a .deb), and the same app in the browser at https://otter.otterware.app. The monorepo follows
Otter Code (our fork of T3 Code) and uses pnpm with Vite+ (`vp`). The desktop app ships through
GitHub Releases with auto-update.

In product copy (the app, the README, otterware.app) the words are: **modules** (Mail,
Calendar, Drive, Browser, Agents; Tasks and Code soon), **connections** (the services you sign in
to: Gmail, Outlook, IMAP, Google Calendar, Todoist, Otter Drive, an OpenClaw gateway, Hermes,
varys), **Labs** (beta and alpha toggles and selects in Settings → Labs), the user's **agents**
over all of it, and **Scheduled** for what agents run on a schedule. Never "Otter Mail" for this
app (the iPhone app keeps that name), "plugins" in UI copy, "products", or "automations".

See [features](docs/features.md) for what each app and mail provider supports. Keep it current
when a feature lands or goes. [Architecture](docs/architecture.md) traces a call through the
apps and explains how to add operations and extensions.

## Where code lives

Start in `extensions/<product>`. Keep an ordinary feature, its tests and every view with
the product that owns it. Create a package for an independent product domain, service,
agent provider or distributable capability. An extension can add several modules, commands,
settings, views, connection providers, agent types and tools. Adding a button, command or
setting usually needs no new package. Read [architecture](docs/architecture.md) and
[connections](docs/connections.md) before changing an ownership boundary.

- `extensions/` contains product implementations. Use `core/` for backend operations and
  storage, `client/` for portable calls, queries and state, `ui/` for desktop and web,
  `mobile/` for phone screens, `shared/` for definitions used on both sides, `desktop/` and
  `preload/` for Electron and `gateway/` for a separately released host companion.
  - `mail/` owns reading, composing, labels, drafts, sign-in codes, storage, sync and delivery
    through Gmail, IMAP and Microsoft Graph. Gate actions on mailbox capabilities. See
    [IMAP](docs/imap.md) and [Outlook](docs/outlook.md).
  - `calendar/` owns events, edits, invitations in Mail, sync and reminders. Calendar can
    start independently of Mail and use a Calendar-only grant.
  - `agents/` owns providers, chat state, turns, approvals, Scheduled and tool execution.
    Each product owns its own tools. Reuse its validated operations and queries.
    Keep provider and storage access inside the owning domain.
  - `browser/` owns Browser tabs, settings, Chrome Web Store support, native messaging,
    the Electron browser session and its agent tools. Use `desktop/os/` for OS differences.
    The desktop app supplies `BrowserHost` and the renderer supplies `BrowserUIHost`.
  - `otter-drive/` and `otter-accounting/` own their workspaces and integrations. Todoist,
    Translation, OpenClaw, Hermes, varys, Claude and Codex have their own packages.
- `packages/runtime` supplies the backend's `Platform`, routing, scopes, writes and storage
  primitives. Under `src/`, `identity/` owns the Otter account, sync, realtime and the
  durable outbox. `connections/` owns shared sign-in, tokens, linked accounts, service
  grants and resource lifetimes. `preferences/` owns settings, UI preferences and
  keybindings. `catalog/` verifies and stores installations per account copy.
- `packages/core/src/core.ts` composes the backend on desktop, web and iPhone. `fake/`
  supplies made-up services and accounts. `test/` exercises the real composition.
- `packages/client` owns the portable bridge, host, connections, settings, preferences,
  module visibility and routes. Keep DOM and native UI out of client code. Apps provide
  storage, focus and notices in `apps/otter-web/src/main/client-host.ts` and
  `packages/mobile/src/client-host.ts`.
- `packages/extension-sdk` (`@otterware/sdk`) defines the public, versioned extension format,
  validation, packaging and grant projection. The host renders installed contributions.
  Until explicitly changed, support only the current external `apiVersion`. Bump it for
  breaking changes and update the SDK, bundled manifests, examples and directory together.
  Do not add old-format readers, compatibility adapters or deprecation windows.
  Desktop and web installs are local to an account copy. Maintainers select the bundled
  contributions in each iPhone app. Installing a package never changes a gateway.
  See [authoring](docs/extension-authoring.md) and [installation](docs/extensions.md).
- `apps/otter-desktop`: the Electron main process (`src/main.ts`: windows, menus, the Dock,
  updates), the preload and core in a utility process (`src/backend.ts`) with
  the desktop platform (`src/platform.ts`: node:sqlite, and safeStorage, dialogs and
  notifications asked of main). Main forwards the windows' invokes to it (`src/backend-host.ts`,
  messages in `src/backend-protocol.ts`), so syncing never holds up the app itself.
  - `src/os/`: everything that differs between macOS and Linux, behind one interface
    (`types.ts`: `HostOS` for main, `BackendOS` for the backend) that `mac/` and `linux/`
    implement: window frame, menu, badge, login items, secrets, default mail app,
    terminals, updates. `features.ts` is what each OS's app shows (`desktopBridge.features`).
    The rest of the app asks `hostOS` / `backendOS` and never checks `process.platform`.
  - `src/handlers/`: the desktop-only handlers (default mail app, …); `backend.ts` there holds
    the ones the backend serves.
  - `src/browser.ts`: sets up `@otter/extension-browser` with what it asks of the app.
  - `src/services/` handles Google and Microsoft loopback OAuth, desktop notifications,
    local agent services and the MCP server in `agent/`. Claude and Codex implement their
    providers in `extensions/{claude,codex}/desktop/`.
  - `src/windows/`: the main window, and where its pages load from.
  - `src/updates.ts`: electron-updater against GitHub Releases.
- `apps/otter-web` builds one React renderer for desktop and web. `index.html` is the main
  window. `src/main/home-view.tsx` composes it from `src/main/home/`, which owns navigation,
  commands, the sidebar, mail and companion panes, their lifetimes and the tour.
  `src/main/shell/` owns shared window controls, the command palette and panes.
  `src/main/extensions/` resolves bundled and installed contributions. Build screens from
  `@otter/ui` and use the domain's client calls. Window and desktop settings calls stay in
  `src/main/app-api.ts`.
  - TanStack Router (`src/main/router.tsx`) uses the hash on desktop and real paths on the
    web, including `/mail/you@gmail.com/INBOX/<id>`, `/agents/<id>`, `/calendar/week` and
    `/settings/appearance`. Share paths through the client's `places.ts`. Older addresses
    without `/mail` or with `/chats` redirect.
  - `src/main/browser-host.ts` connects Browser to the window and the side panel for links.
    `extensions/agents/ui/` shows chats over Mail (⌘E) or in the Agents workspace.
    `extensions/agents/client/chat-store.ts` syncs them through core.
  - In the browser shell (`src/web/`), one tab holds the Web Lock and hosts core in a Web
    Worker with SQLite on OPFS. `backend.ts` coordinates tabs. `worker-host.ts` routes requests
    and effects to the right tab. `bridge.ts` stands in for the preload. `mail-oauth.ts` adapts
    Google and Microsoft sign-in through the relay.
  - Shortcuts are commands in `src/main/keybindings/commands.ts`, each in one scope, matched by
    TanStack Hotkeys. Handle them with `useCommandHandlers`, never a `window` listener. See
    [Keyboard shortcuts](docs/architecture.md#keyboard-shortcuts).
  - Use `src/main/os-names.ts` for Mac or computer in copy and `shortcutText("mod+k")`
    for shortcuts (⌘K, Ctrl+K).
- Each bundled extension declares `package.json#otter` with `apiVersion`, ID, display name,
  description, data use, `contributes` and optional platforms, order, Lab and entitlement.
  `packages/contracts/src/extensions.ts` validates it. Declare stable IDs for contributions.
  - Export `./manifest` and the parts the package supplies. Desktop prefers `./desktop` over
    `./core`. Web and phones load compatible core contributions. The renderer uses `./ui`,
    and Otter Agents also has `./mobile` contributions. Add the package to consuming apps'
    dependencies. Run `pnpm extensions:sync` after changing manifests, entry points or app
    membership. Include the generated registries. Never edit them by hand.
  - The shells pass their lists to `startCore`. `packages/runtime/src/extensions.ts` installs
    typed operations and scopes activations. Register declared tools, connection providers
    and agent types during `activate(context)`. Put enabled-only background work in `start`.
    An `AgentType` creates a `ChatProvider` per configured agent. Settings and secrets belong
    to that agent's ID, which chats and scheduled tasks name.
  - Use the kits `@otter/core/extension-kit`, `@otter/otter-desktop/extension-kit`,
    `@otter/otter-web/extension-kit` and `@otter/mobile/extension-kit` on their respective
    targets. Use `@otter/client` in portable view logic. Keep shared contracts, traits and
    form logic in `shared/`, free of DOM and native UI.
  - A module supplies its sidebar and main content. Preserve existing routes. Hiding a
    module leaves sync and tools available. Disabling a package stops its contributions.
    Accounting needs both the `modules:accounting` Lab (dev and nightly) and user opt-in.
    Its `./fake` supplies the made-up server alongside core's.
- `apps/otter-agents-mobile` (`@otter/otter-agents-mobile`): Otter Agents for iPhone on Expo (React Native),
  with chat, agent setup and Scheduled. See `docs/expo-migration.md` for the cutover checks.
  It runs core in the app's own JavaScript runtime (`index.ts`, `src/core.ts`) with agent
  and Drive extensions and no mail or calendar. Routes in `src/app/` lead to feature screens
  in `extensions/agents/mobile/` and `extensions/otter-drive/mobile/`. Account, Settings,
  the bottom bar and tabs stay in the app. Its `ios/` comes from `expo prebuild` and is
  never committed. See its
  README.
- `apps/otter-mail-mobile` (`@otter/otter-mail-mobile`): Otter Mail for iPhone, on Expo (React Native).
  It starts Mail through `@otter/mobile` and calls `@otter/extension-mail/client/*`.
  Keep Expo routes thin. `extensions/mail/mobile/` owns mailbox, thread and compose, each with
  its own folder for components and hooks. The Swift notification extension
  (`targets/notifications`) fetches directly from providers. The app
  keeps the App Store record of the Swift app it replaced (`dev.otterware.mail`), and its first
  launch over a Swift install imports that install's account, mailboxes, preferences and
  recovery drafts. Its `ios/` is generated by `expo prebuild` and never committed. See its
  README.
- `packages/mobile` (`@otter/mobile`): what the Expo apps share to host core: its Platform on
  iOS (`src/platform.ts`: expo-sqlite, files, the Keychain), the bridge the screens call it
  through (`src/bridge.ts`, a `desktopBridge` over core in the same runtime, messages copied as
  between processes), `@otter/client`'s host, what Hermes lacks (`src/polyfills.ts`), a self-test
  of all of it, and the native module behind them (`ios/`, Swift, `OtterMobile`). Mail OAuth
  runs through `src/mail-auth.ts` and `ios/MailAuth.swift`. The two apps share Settings in
  `src/settings/`, including the Otter account, color scheme, usage, About and licenses.
- `packages/ui-native` (`@otter/ui-native`): the design system on React Native, for the Expo
  apps: `@otter/ui`'s tokens as typed data (`src/tokens.ts`, generated by `pnpm design:tokens`:
  never edited), the phone's palette, type and fonts over the same names (`src/phone.ts`),
  `useTheme()` (`src/theme.ts`), and the components under `@otter/ui`'s names, drawn with
  `StyleSheet` (no Tailwind on native). Lint keeps the DOM and `@otter/ui` out of all three.
- `packages/contracts` holds shared models, Effect schemas, typed operations and events
  (`src/operations.ts`, `src/events.ts`). It includes `DesktopBridge` (the `window.desktopBridge`
  API the preload exposes), the relay's API
  (`src/relay.ts`), Lab flags (`@otter/contracts/flags`), rail module manifests and resolution
  (`@otter/contracts/modules`), Otter Drive's public API schemas, types and constants
  (`src/drive.ts`, `@otter/contracts/drive`), Otter Accounting's (`src/accounting.ts`), and shared
  identity contracts (`src/identity.ts`).
- `packages/ledger` (`@otter/ledger`): Otter Accounting's ledger over any SQLite, and a
  workspace's API over it: accounts, statement lines (facts, never rewritten), what's decided
  about them (a layer), and the append-only change log that is its history and its Undo. The
  Accounting server runs one per workspace; the extension's made-up server runs the same.
- `packages/ui` (`@otter/ui`): the design system, shadcn-style on Base UI (Radix is gone, and
  lint refuses it): the tokens (`src/styles/tokens.css`), the Tailwind theme and shared CSS
  (`globals.css`, which the app's `styles.css` imports first), and every component a screen is
  built from, primitives (Button, Dialog, menus, Select, Tooltip…) and patterns (the sidebar,
  settings rows, chips, toasts, the command list). Its README has the rules: build from the
  components, paint with tokens, type and radius on the scales. Something a second screen
  would use goes here, not in the app; extensions import it directly.
- `design/`: `otter.pen`, the design file (pen.dev), drawing the same tokens and components
  under the same names; `tokens.json`, its variables, generated from the tokens
  (`pnpm design:tokens`); its README says how the two stay in sync and maps each design
  component to its code. A change to a token or a component lands in both.
- `packages/shared` holds portable code used across packages, including mail address rules,
  identity sessions, Drive storage and transfers, color themes, error reporting and demo data.
- `apps/otter-server` serves https://relay.otterware.app and https://relay.mail.otterware.app
  for installed clients (`src/hosts.ts`). It's a Cloudflare Worker using Hono, better-auth,
  Drizzle on D1 and a Durable Object per user. Routes live beside `src/worker.ts`, including
  `mailbox-routes.ts`, `sync-routes.ts`, `push-routes.ts` and `realtime-routes.ts`.
  - Each device reads its own copy of the account's preferences, mailboxes, agents and chats.
    See `packages/contracts/src/agent-sync.ts` and `packages/runtime/src/identity/account-sync.ts`,
    `connections/linked-accounts.ts` and `preferences/preferences.ts`. Agents need an Otter account.
  - Realtime mail travels from Gmail through Pub/Sub and the relay to a WebSocket on each
    signed-in device. Opt-in background notifications use encrypted limited Gmail or Outlook
    grants (or an IMAP password) to verify unread arrivals and renew watches. APNs carries
    routing IDs and generic text. The iPhone enriches directly from the provider. The web
    app's Gmail tokens pass through the relay without being stored. The desktop app's never
    do. See the [relay README](apps/otter-server/README.md).
- `apps/otter-accounts-server`: https://accounts.otterware.app (`@otter/otter-accounts-server`), a Cloudflare Worker
  (Hono, better-auth, Drizzle on D1) owning the shared Otter identity (OIDC provider for Drive
  and Otter web/relay, plus the private `MailIdentity` service binding for `apps/otter-server`).
  Preserve canonical user IDs, existing session tokens, signing keys and secrets; never broaden
  cookies to `.otterware.app` (Drive serves executable uploaded content on a sibling origin);
  keep installed Mail clients compatible through the private service binding; apply D1 migrations
  before deploying; test locally with fake Google identities, never real user accounts.
- `apps/otter-drive-server`: https://drive.otterware.app (`@otter/otter-drive-server`), Otter Drive's standalone web app
  and API (TanStack Start + Cloudflare Worker, D1, R2, and `usercontent.otterware.app` for
  content). Keep public API schemas in `packages/contracts/src/drive.ts`; artifact files and
  published versions are immutable (updates always create a new version); serve raw uploaded
  content from the cookie-isolated `usercontent.otterware.app` origin; never expose Cloudflare,
  D1, R2, OAuth or Better Auth secrets to the CLI; write D1 migrations expand-then-contract so
  they work with the live Worker; read and write bytes through `src/server/storage/` (`storageFor`,
  `uploadStorageId`), never `env.ARTIFACTS` directly.
- `apps/otter-accounting-server`: https://accounting.otterware.app (`@otter/otter-accounting-server`),
  Otter Accounting's API, a Cloudflare Worker with no pages (Hono): a directory in D1 (sessions,
  workspaces, members) and `@otter/ledger` per workspace, each in its own Durable Object, so a
  workspace's ledger can't reach another's. Its sessions come from Otter Accounts through the
  relay, as Drive's. Money is integer minor
  units; a ledger migration only adds (each object migrates when it next wakes); never write a
  query that names a workspace: the object is the workspace.
- `apps/otter-drive-cli`: the `otterdrive` npm package, the CLI for Otter Drive (published via
  `.github/workflows/publish-otterdrive-cli.yml` when its version bumps on `main`).
- `apps/website`: https://otterware.app (`@otter/website`), Otter's marketing site, module pages,
  privacy policy, terms and Otter's changelog (`/mail/changelog/`), plain HTML and CSS assembled
  by `apps/website/scripts/build.ts`.
- `skills/otterdrive`: the agent skill (`SKILL.md`) for the `otterdrive` CLI.
- `native/translator`: a Swift command-line helper for Apple's on-device Translation. It reads a
  JSON request on stdin and prints JSON. Building it needs full Xcode (macOS 26 SDK).
- `scripts/`: dev runner, desktop packaging (`build-desktop-artifact.ts`), release helpers.
- `assets/`: app icons like T3 Code's: `prod/` for stable, `nightly/` for the night sky, and `dev/`
  for the blueprint. The iPhone apps have stable and dev icons. The desktop and web app are drawn
  from Otterware's mark, `prod/otterware-symbol.svg`; Otter Mail for iPhone from
  `prod/otter-mail-symbol.svg`. `pnpm icons:export` regenerates them all.
  `agent/` is Otterware's agent (the Pilot): the app draws it with `AgentIcon`
  (`apps/otter-web/src/main/shell/agent-icon.tsx`), the iPhone with its `OtterAgent` image.
- `changelog/`: notes on Mac and web releases (`<version>.md`, images in `images/`), shown on
  otterware.app/mail/changelog (built by `apps/website` from here, up to `apps/otter-desktop`'s version) and
  on the version's GitHub Release (workflows copy it there); the app only links there. A note is
  marketing, written only when the user asks for one (the `write-changelog` skill). Format in
  `packages/shared/src/changelog.ts`.
- `apps/otter-web-server/`: https://otter.otterware.app (mail.otterware.app redirects there), a Cloudflare Worker: the web app, at `/` and any other
  page that isn't a file (the app's own routes). Otter's page, privacy policy and terms are
  on https://otterware.app/mail/ (`apps/website`, with every Otterware module's page);
  their old addresses here redirect there.
- Errors: Sentry, scrubbed, from the desktop app, the web app and the relay
  (`packages/shared/src/error-reports.ts`; docs/error-reports.md). Log with `logger.error`
  or `logger.failure` and pass the Error: that's what gets reported. A fix for a reported issue
  says `Fixes <SHORT-ID>` in its commit or PR, so Sentry resolves it with the release.
- Usage analytics: anonymous and opt-in, to PostHog, only through `@otter/client`'s `track()`
  (docs/analytics.md).
- Deploys: the four servers (`apps/otter-server`, `apps/otter-accounts-server`, `apps/otter-drive-server`,
  `apps/otter-accounting-server`) and `apps/otter-web-server/` go out with a release (below), never on
  merge. Nightly and stable share the servers, so a server must keep working with older apps. Cloudflare
  Workers Builds deploys `apps/website` on pushes to `main` that touch it; `.github/workflows/publish-otterdrive-cli.yml`
  publishes `apps/otter-drive-cli` (`otterdrive`) to npm when its version bumps. GitHub Actions
  smoke-tests the relay every 6 hours (keyless Google Cloud access).

## How the pieces talk

The app is local-first. The renderer reads the SQLite cache through the client. Core syncs
directly with Gmail, Outlook or IMAP. The Otter account links mailboxes across devices.
Desktop can run without one. Web needs one to keep its sign-ins alive.

- Declare calls in `@otter/contracts`. Implement a validated, typed operation in the owning
  domain. Core binds tables in `packages/core/src/core.ts`. Preserve existing channel names, including
  `gmail:` for all mail providers. A call returns its result directly.
- Use client APIs in screens. `@otter/client/bridge` provides `ipc` (Promise), `request`
  (Effect) and `listen` (returns an unsubscribe function). Use `clientFor` for extension
  contracts. Declare events in `@otter/contracts/events` and emit with `broadcast`.
- Core and client share contracts and shared code. Keep them independent of one another.
  Never import Electron, Node or backend internals in a screen. Go through the appropriate
  app host for platform capabilities.
- Write backend work in Effect from end to end, with named failures in its types.
  Keep pure logic in plain functions and screens in plain
  React. Read data from outside with a schema, never a cast. See
  [Effect and types](docs/architecture.md#effect-and-types).
- Each `startCore` owns one managed runtime. Scope work and
  cleanup to the backend, account, mailbox or view that started it. Keep mutable caches
  backend-local. Await shutdown before replacing the host.
- A Promise may keep running after interruption. Pass an abort signal when supported and
  recheck ownership before a late callback can publish or undo changes. Drain accepted
  writes before releasing storage. Preserve uncertainty when delivery loses confirmation.
  See [lifetimes and failures](docs/architecture.md#lifetimes-and-failures).

## Dev

- `pnpm install`, then a dev command: an app and what it opens on (`scripts/dev-runner.ts`;
  [What a dev run opens on](docs/development.md#what-a-dev-run-opens-on)). `pnpm dev` runs the
  web app on :5833 with a local relay on :8787 (open it in a browser, e.g. the T3 preview);
  `pnpm dev:desktop` the desktop app (Vite dev server + main-process watcher + Electron with
  reload). Both render the same `apps/otter-web`, so UI work is checked in the browser. Their data:
  - (nothing): an empty sandbox.
  - `:fake` (`pnpm dev:fake`, `pnpm dev:desktop:fake`): made-up mailboxes from pretend Gmail,
    Outlook and Todoist, and a pretend relay with a made-up Otter account, scripted agents,
    their chats and scheduled tasks (`packages/core/src/fake`): no accounts, no network. Build
    and test against it; see the `test-otter` skill (`.agents/skills`).
  - `:demo` (`pnpm dev:demo`, `pnpm dev:desktop:demo`): the demo accounts, already added: the
    dedicated `otterware.demo@gmail.com` Google account, an Outlook one and the local IMAP
    server's (`pnpm imap-server`, started for you). For real Gmail, Google OAuth, Contacts, Calendar
    or IMAP checks. They come from `OTTER_DEMO_MAILBOXES` in the main checkout's ignored
    `.env.local` (shared with T3 worktrees by symlink); `--login` signs them in once per machine.
    Preserve the demo fixtures and send test mail only to the demo accounts themselves. Keep
    credentials out of logs, commits, screenshots and app bundles. See
    [Demo mailboxes](docs/development.md#demo-mailboxes).
  - `:real` (`pnpm dev:desktop:real`): a copy of the user's installed desktop app, signed in to
    their own mail, calendars and agents, without their Otter account. Run it only when the user
    asks for it. It is their live mail: read freely, but never send, reply, delete, archive,
    unsubscribe, RSVP, change settings on a server or anything else lasting unless they say so
    for that action. Don't screenshot or quote their mail beyond what the task needs. See
    [Your own data](docs/development.md#your-own-data).
- `pnpm agents-server`: real OpenClaw and Hermes gateways in Docker, a pair per checkout, running
  the Otter plugins from this checkout's `extensions/`, on your Codex sign-in.
  `pnpm dev:desktop:fake --agents openclaw,hermes` connects them to a made-up account.
  The web equivalent is `pnpm dev:fake --agents openclaw,hermes`. Test a change to a gateway plugin or an agent's client against them. See
  [Agent gateways](docs/development.md#agent-gateways).
- `pnpm dev:mobile:agents`: Otter Agents on Expo in the simulator (a development build, then
  Metro); `pnpm dev:mobile:agents:fake` over core's made-up account, agents and chats.
- `pnpm dev:mobile:mail`: Otter Mail for iPhone in the simulator (a development build, then
  Metro); `pnpm dev:mobile:mail:fake` over core's made-up mailboxes.
- `pnpm start` runs the built app unpackaged; `pnpm dist:desktop:dmg` builds a DMG in `release/`
  (on a Mac), `pnpm dist:desktop:deb` a .deb (on Linux).
- Data homes (`apps/otter-desktop/src/paths.ts`, as in T3 Code): the installed app uses
  `~/.otter/userdata` (`~/.otter-mail/userdata` for installs from before the rename, never
  moved); dev runs use `~/.otter/dev`, or `<worktree>/.otter` in a linked worktree, and a
  `<kind>/` home beside it for `:fake`, `:demo` and `:real`. `--home <dir>` overrides and
  `--reset` starts one over. Never point dev at the installed app's home (the runner refuses).
- Main-process logs: the terminal, and `logs/main.log` in the state directory.

## Releases

One workflow, Release, ships every app: it runs every 6 hours (UTC) and on demand
(`gh workflow run release.yml`), working out which apps have unreleased changes on `main`
(`scripts/release-plan.ts`) and releasing only those (no-oping when nothing changed). Merging to
`main` does not trigger a release per merge, so merging several branches in a row batches into
one release. The desktop app (Mac and Linux) and the web app have stable and nightly channels.
The iPhone apps release separately, each with its own version:

- The servers ship first, with whichever nightly or iPhone release finds them changed: the job moves the
  `deployed` branch, which Cloudflare deploys (D1 migrations, then the Worker). Alone, for an urgent
  fix: `apps=servers`. A stable release deploys none.
- Mac, Linux and web ship a nightly for changes to their workspace inputs. The release
  planner follows manifests and source dependencies. Phone-only screens and independent
  [gateway releases](docs/gateway-companions.md) stay out of app nightlies.
  A newer nightly cancels an older one still building. Run it with `gh workflow run release.yml`
  (ships whatever changed), `apps=desktop` for a desktop nightly now, or `channel=stable` to
  promote the latest published nightly commit (an optional stable version overrides its previewed
  version). A `vX.Y.Z` tag releases that exact commit. Each release builds the DMG and .debs
  (x64, arm64). Settings → General selects Stable or Nightly on this computer; updates offer
  "Restart to update" at the foot of the window's left rail. Both channels use the same app identity and data; their
  icons change with the installed build. A release never needs a changelog note: don't write one,
  or ask about one, unless the user asks.
- Web: each release deploys it too: a nightly, once its checks pass, to the
  `otter-mail-site-nightly` Worker; a stable release, after its GitHub Release, to otter.otterware.app. Both answer at
  otter.otterware.app (one browser cache and sign-in): Settings → General's channel sets a
  cookie the stable Worker routes on (`apps/otter-web-server/src/worker.ts`); open tabs offer "Reload to update".
- iPhone: Otter Mail (`apps/otter-mail-mobile`) ships on the same schedule / manual run when `main`
  has unreleased changes to it or what it bundles (the shared packages, the Translation
  extension): as an over-the-air update (EAS Update) when its native code is the last build's,
  else as a patch build. Run it by hand with `apps=iphone` (forces a build) and a `bump` for a
  minor or major version. `scripts/release-ios.ts` generates the Expo native project, archives it
  with `xcodebuild`, uploads to TestFlight, and the workflow tags `ios-vX.Y.Z`. Otter Agents
  (`apps/otter-agents-mobile`) is released the same way with `apps=agents` and `ios-agents-vX.Y.Z` tags.
  `scripts/release-plan.ts` follows each phone's dependencies, including Drive for Agents.

`docs/runbook.md` is the short version of shipping each part; details in `docs/release.md`.

## Verifying

Before handing work back, run and fix:

- `pnpm typecheck`
- `pnpm lint`
- `pnpm health` (unused code, copies, suppressions; [limits](docs/development.md#keeping-the-code-healthy)
  only come down)
- `pnpm fmt`
- `pnpm test`
- `node --test scripts/architecture.test.ts scripts/privacy.test.ts scripts/extensions.test.ts scripts/extension-catalog.test.ts`

For UI or behavior changes, run the app and check the change in it, at a 1600x1000 viewport.
For an iPhone app, build it (`pnpm dev:mobile:mail`, `pnpm dev:mobile:agents`) and check the
change in the simulator, in light and dark.
For a gateway plugin (`extensions/*/gateway`) or an agent's client, run it on the real gateways
(`pnpm agents-server`) and drive the path you changed: a turn in an Otter chat, a delivery, an
approval, what the plugin tells the relay ([Agent gateways](docs/development.md#agent-gateways)).
Unit tests and loading the plugin don't count. Nothing is published, and no gateway someone uses
is updated, before this.

Pull requests follow the `pr` skill (`.agents/skills`): a PR that changes what users see carries
screenshots or a recording, attached with `gh pr create --attach`.

## Taste

- Otter is alpha software: nobody depends on what came before. Ideally never keep legacy: when
  something is replaced or unused, delete all of it (its code, its data, the infrastructure that
  served it), with no compatibility paths, fallbacks or stubs kept for later.
- Small, obvious code. Don't add machinery a change doesn't need.
- Match the surrounding code: its naming and idioms.
- Be aggressive about removing useless code comments, and avoid adding them. Skip narration,
  file introductions, section dividers, and comments that repeat names or nearby code. Keep
  tooling directives, required attribution, and explanations of non-obvious constraints,
  invariants or workarounds.
- Credit what you copy. Code ported or adapted from another project (T3 Code above all, a
  component registry, a library's source) is checked for a license that allows it, then gets a
  one-line header naming the project, its file and its license, and an entry in
  `THIRD_PARTY_NOTICES.md` and in `third-party-licenses.config.json`, which the apps' list of
  licenses is made from (docs/development.md#open-source-licenses). The same goes for fonts,
  images and sounds: none without a known source and a license that allows it. Following another
  app's design in our own code needs no notice; say whose it is in the PR.
- The mail cache is local-first: the UI renders from SQLite and sync catches up. Keep IPC
  payloads small and never block the renderer on Gmail.
- The desktop app targets macOS (Apple Translation, the Dock badge) and Linux (Debian first:
  xdg); the web app runs in current browsers. Put what
  differs by OS in `apps/otter-desktop/src/os`, gate UI with `features`, never with ad-hoc checks.
- Each app shows only what works on it. Hide what it doesn't have; don't show it disabled or
  labeled "Available in the Mac app" (an error explaining why something just failed may say so).
