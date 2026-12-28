# Architecture

Start with the product name. A change to replies goes in [Mail](../extensions/mail), a change
to invitations goes in [Calendar](../extensions/calendar) and a change to turns goes in
[Agents](../extensions/agents). Each owns its data, operations, views and tests. A new button,
setting, command or tool usually needs only a change inside its owner's folder.

## Where a change belongs

| Working on                                                 | Start here                                                                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Mail list, reader, drafts, delivery, labels, sign-in codes | [mail](../extensions/mail)                                                                                                    |
| Events, invitations in Mail, meeting responses, reminders  | [calendar](../extensions/calendar)                                                                                            |
| Chats, turns, approvals, Scheduled and tool execution      | [agents](../extensions/agents)                                                                                                |
| Internet tabs, Chrome extensions, desktop browser tools    | [browser](../extensions/browser)                                                                                              |
| Files, sharing and Save to Drive                           | [otter-drive](../extensions/otter-drive)                                                                                      |
| Statements, reviews and reconciliation                     | [otter-accounting](../extensions/otter-accounting) and [ledger](../packages/ledger)                                           |
| A service or agent integration                             | Its own folder in [extensions](../extensions), such as [todoist](../extensions/todoist) or [openclaw](../extensions/openclaw) |
| Shared sign-in, service grants and account removal         | [connections](../packages/runtime/src/connections) and [the connection guide](connections.md)                                 |
| Adding an installable integration                          | [SDK](../packages/extension-sdk), [example](../examples/linear-extension) and [author guide](extension-authoring.md)          |
| Routing, the rail, settings or window layout               | [renderer shell](../apps/otter-web/src/main)                                                                                  |
| Host startup, native integration or updates                | The app under [apps](../apps) and the [shared phone host](../packages/mobile)                                                 |

Within an extension, `core/` runs in the backend. `client/` holds portable calls, queries and
state shared by React and React Native. `ui/` serves desktop and web, `mobile/` serves the
iPhone, and `shared/` holds definitions used on both sides. A package includes only the parts
it needs. Electron code lives in `desktop/` or `preload/`. An adapter that runs on a separate
agent host lives in `gateway/` and has its [own release](gateway-companions.md).

For example, find a reply's addressing rules in [client/reply.ts](../extensions/mail/client/reply.ts),
the editor in [ui/compose](../extensions/mail/ui/compose) and the phone editor in
[mobile/compose](../extensions/mail/mobile/compose). Put an interaction or subscription in a
named hook, an independently meaningful part of a screen in a component, and a calculation in a
plain function. Use kebab-case filenames and keep tests beside the code they exercise.

## One package can do several things

An **extension** is a unit of ownership and distribution. Create one for an independently
maintained service, provider, product domain or capability. A **module** is a place people can
open in the app. A **connection** is one configured instance of a service. A **resource** is
something that connection makes available, such as a mailbox or calendar.

- Mail has a module. Reading, composing and detecting sign-in codes all belong to Mail.
- Calendar has a module and contributes invitation handling to Mail. Todoist can turn a message
  into a task without adding a workspace. The package receiving the action owns the result.
- One OpenClaw package can register an agent type, a connection provider and settings.
  Adding a second gateway creates a connection. Adding another action extends the same package.
- One package can contribute several modules. Keep its identity stable and give each module
  its own ID, route, order and visibility. Hiding a workspace leaves sync and tools available.
  Disabling the extension withdraws its contributions and stops its active jobs. A connection
  controls which account the work uses. A tool still needs access and the user's approval policy.

The [manifest](../packages/contracts/src/extensions.ts) in `package.json#otter` lists supported
platforms, data use, API version and named contributions. The [module resolver](../packages/contracts/src/modules.ts)
applies platform, Lab, entitlement, package, module and feature choices. For example, Accounting
requires both its Lab and user opt-in. The [registry](../apps/otter-web/src/main/extensions/registry.ts)
combines built-in and installed contributions. The shell opens modules through registered
[workspaces](../apps/otter-web/src/main/extensions/workspaces.ts) and mounts individual
[slots](../apps/otter-web/src/main/extensions/slots.tsx) with stable keys. Add a module by
registering its sidebar, content, icon and optional settings beside its implementation. Use the
existing route and search mechanisms. An ordinary new module needs no branch in the shell.

## How core runs

[Core](../packages/core/src/core.ts) composes the backend. [Runtime](../packages/runtime/src)
provides the platform, Effect scopes, routing, storage primitives, credentials, Otter identity,
connections, preferences and install manager. Product backends sit above those services. The
[client](../packages/client/src) provides the bridge, query helpers, account state, routes and
preferences. Backend and client share [contracts](../packages/contracts/src) and portable
[helpers](../packages/shared/src). They communicate through typed calls and events.

| Host    | How the app reaches the backend                                                                                                                                                                                                                                                                                  |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop | [Main](../apps/otter-desktop/src/backend-host.ts) forwards calls from the preload to a [utility process](../apps/otter-desktop/src/backend.ts). Main owns windows, OS integration and process recovery.                                                                                                          |
| Web     | [One tab](../apps/otter-web/src/web/backend.ts) holds a Web Lock and hosts a [worker](../apps/otter-web/src/web/worker.ts) with SQLite on OPFS. [Routing](../apps/otter-web/src/web/worker-host.ts) sends replies and pickers to the initiating tab.                                                             |
| iPhone  | Each app creates a [mobile host](../packages/mobile/src/start.ts) and connects it to core in its own runtime. The bridge copies messages. [Mail](../apps/otter-mail-mobile/src/core.ts) starts Mail. [Agents](../apps/otter-agents-mobile/src/core.ts) starts the chat runtime and agent and Drive integrations. |

Each app passes [`hostLayer`](../packages/runtime/src/host.ts) to `startCore`. Each call creates
an Effect `ManagedRuntime` with its own [services](../packages/runtime/src/services.ts), HTTP
client and [state](../packages/runtime/src/scope.ts).
[Identity](../packages/runtime/src/identity/start.ts) restores the account before domains read
saved connections. Mail and Calendar can start together or independently. A Calendar-only host
uses `hostLayer(host, ["calendar"])` and can sync directly without a mailbox grant or message tables.
The agent runtime is available to tools and chats independently of the Agents workspace.

Core binds the operation tables and activates the host's bundled extensions. It then attaches
account listeners and starts background refreshes after the first reads get a head start.
Several backends can run in one JavaScript process. At an app boundary use that backend's
`core.runPromise` or `core.runFork` and bind native callbacks when registering them.
Await `core.shutdown()` before closing its storage. Put new OS capabilities behind
[host services](../packages/runtime/src/services.ts)
or the [client host](../packages/client/src/host.ts). Views use [ui](../packages/ui) or
[ui-native](../packages/ui-native) and their host kits.

Keep data access inside the product that owns it. For example, [Mail sharing](../extensions/mail/core/sharing.ts)
checks the mailbox and selected message. Todoist gets a link, a granted catalog action gets
the subject, and Drive or Accounting can request the message or one specific file. A file read
expires when the mailbox is disabled, even if the user re-enables it before the download ends.

## Adding an operation

Follow `gmail:getMessage` from the reader to the local cache. The `gmail:` prefix serves all
mail providers, including IMAP and Microsoft Graph.

1. Add an RPC to the [Mail group](../packages/contracts/src/rpc/mail.ts). Declare schemas for
   its payload, success and failures. Both ends check the values. For a long list, set
   `stream: true` and declare the item schema. The [call signatures](../packages/contracts/src/rpc/schema.ts)
   come from the group.
2. Validate input and access in the [owning operation](../extensions/mail/core/operations/reading.ts).
   Return an Effect and include it in the [Mail table](../extensions/mail/core/operations/mail.ts).
   Core binds the table once. Keep storage and provider calls inside the owning domain.
3. Add a method on [mailApi](../extensions/mail/client/api.ts). The [bridge](../packages/client/src/bridge.ts)
   provides `ipc` for Promise callers, `request` for Effect callers and `clientFor` for an
   extension contract. Keep query keys, invalidation and optimistic updates in the client.
   [Mail tools](../extensions/mail/core/tools/reading.ts) reuse the same operations or queries.
4. Declare events other views need in [event schemas](../packages/contracts/src/rpc/events.ts). Call
   `broadcast` in the backend. In the client, use `eventStream` or `listen` for a synchronous callback. Dispose the subscription with its
   owner. Return a result directly to the caller. Test validation, permissions, lifecycle,
   recovery and what observers see.

## Effect and types

Backend work is written in Effect from end to end, so its failures, cancellation and cleanup show
in its types. The apps' backend and the four servers all are. Write new work this way.

- **Effect** for anything that waits, fails, retries, runs beside other work or holds a resource:
  operations, providers, sync, agents, the servers. Prefer what Effect has (`Schedule`, `Semaphore`,
  `Stream`, `Scope`) to writing it again.
- **Plain functions** for logic that only computes, such as parsing, sorting and formatting.
- **Plain React** for screens, through `@otter/client`.
- **One way out.** `Effect.runPromise` belongs at an edge that needs a Promise: a screen, an SDK's
  callback, the platform. Backend code calling backend code yields the Effect.
- **Named failures.** Use `Data.TaggedError` inside one process and [Schema.TaggedError](../packages/contracts/src/failures.ts)
  for failures a caller needs across RPC. Use `Effect.catchTag` for recovery. Translate an external
  failure at the boundary, as in [Drive](../extensions/otter-drive/core/transport.ts). Keep plain
  `Error` out of a named union because it erases the distinction. Reserve `attempt` and `evaluate`
  without an error mapping for failures that every caller just reports. Let bugs surface as defects.
  Preserve uncertain delivery or calendar writes when a request loses confirmation.

A type has one owner:

- **Data from outside** (a provider, a gateway, a file, stored JSON) is `unknown` until an Effect
  Schema in the owning domain or `@otter/contracts` has read it. Derive the type with `typeof x.Type`
  and compile its decoder once, beside it. `unknown` stays inside the function that reads: a shared
  reader takes the schema and returns its type, as `entry(key, storedChat)` does. A cast like
  `(await response.json()) as Message` checks nothing and fails later, somewhere else. Read only the
  fields used, and don't refuse a whole message for one odd field the app can do without.
- **A type one file uses** stays in that file. A shared one lives with its domain under a name that
  says which it is: `DriveFolder`, not `Folder`.
- **What Otter keeps or syncs** (chats, accounts, preferences, saved state) may come from a newer or
  older Otter. Check only the few fields the code needs and keep the value whole: `Schema.declare`
  over a minimal check, or `Schema.StructWithRest`. `Schema.Struct` drops the keys it doesn't list, so
  writing back what it read loses them. In a list, skip the record that can't be read, not the list. The same
  goes for a provider's object that is edited and sent back.
- **No drawers.** Avoid `types.ts`, `utils.ts` and `helpers.ts`. When a folder gets crowded, group it
  by feature (reader, list, compose), never by kind (hooks, types).

### Testing Effect code

Write new Effect tests with `it.effect` from `@effect/vitest`. Return the Effect from the test.
For a retry or timeout, start the work with `Effect.forkChild`, advance `TestClock` from
`effect/testing` and join the fiber. Each test gets a clock and a scope. Provide only the
services the code uses with `layer`. Use `{ buildPerTest: true }` for mutable fixtures, as in
[Graph requests](../packages/runtime/src/connections/graph-retries.test.ts). Import `vi` from
`vite-plus/test` so Vite+ can hoist module mocks.

Convert existing Effect tests as you work on their area. Keep ordinary Vitest tests for plain
functions and React screens. Keep the real SQLite and backend composition in
[`packages/core/src/test`](../packages/core/src/test).

## Lifetimes and failures

Keep provider SDKs, React, TanStack Query, Zustand and platform callbacks at their natural
boundaries.

- Build external clients from [`httpClient`](../packages/runtime/src/http.ts). The shared fetch
  transport turns off trace propagation. Each service handles its credentials, response
  schemas, deadlines and retry decisions. Scope response bodies and stream large transfers.
  Retry a write only when the service confirms that it rejected it.
- Wrap throwing work in `evaluate` and Promise APIs in `attempt`. Pass the supplied abort signal
  when supported. An interrupted Promise can continue. Recheck the originating backend,
  account copy, connection, grant or activation before publishing, writing, reverting or retrying.
- An interrupted Effect stops where it is. What must finish once begun (a change the server took, then
  its local half) is `Effect.uninterruptible`, or a `commit` when it outlives its caller.
- A plain throw inside `Effect.gen` is a defect, which `Effect.catch` doesn't see.
- Background work says so with `CurrentLane`, so what the user does goes first on every platform.
- Acquire resources with a release action. Use [scoped subscriptions and background jobs](../packages/runtime/src/background.ts)
  for work that ends with the backend. A request can end before a refresh. A component can
  unmount before a response. Give timers, listeners and cache entries an explicit owner.
- Yield `backendState` for state owned by the backend. Its `.current()` accessor is for
  synchronous code in the same context. Use `localState` for serialized device snapshots
  published after persistence. Serialize conflicting changes by their affected keys.
  [Accepted writes](../packages/runtime/src/writes.ts) can outlive a caller's deadline. Drain
  them before releasing storage. Lost confirmation of a send is an uncertain outcome. Preserve
  the receipt for review and never retry it blindly.

## Account and mailbox ownership

The Otter user, the device's copy of that user's data and a connected mailbox have different
lifetimes. Choose the narrowest owner that can change the result.

- Use `accountDataId` for account-specific queries, pending edits and events. A 401 hides the
  copy while keeping its outbox for the same user's return. Explicit sign-out or a different
  owner discards it. Keep signed-in preferences in the account copy and standalone choices on
  the device. [Account sync](../packages/runtime/src/identity/account-sync.ts) groups related
  settings and credential changes for replay. Pending secret values stay in the platform's
  secret store, referenced by the outbox.
- Use [mailboxPrincipal](../packages/contracts/src/mail.ts) and
  [useMailboxSelection](../extensions/mail/client/selection.ts) for selections. A mailbox ID
  can outlive a login or a change of IMAP server. Capture a mailbox session before a request
  that might outlive the connection. Reach SQLite
  through [databaseOf](../packages/runtime/src/sql-client.ts), which gives a store Effect's
  `SqlClient` once its tables are there. Each store lists its migrations by number, and its
  database records which ran. Never edit one that shipped. Only add to a table: Stable opens a
  database Nightly changed.
- Decode rows with a schema. Keep steps that must hold together in `sql.withTransaction`, or in
  `undisturbed` when they only check before one write. Never wait on the network, files or the
  keychain inside a transaction: everything else that needs the database waits too.
- An open draft also has a revision. Carry it through saving, sending and discarding. Preserve
  conflicting edits until the user chooses a version. Check the draft and the outgoing
  submission when reconciling an uncertain send.

The [relay](../apps/otter-server/src) handles account sync, mailbox notifications and realtime
delivery. [Accounts](../apps/otter-accounts-server) owns shared identity. Drive and Accounting
have their own servers. Preserve user IDs, sessions, storage locations and wire names.
See [shared identity](shared-identity.md) and [deployment rules](../AGENTS.md).

## Keyboard shortcuts

Every shortcut is a command in
[`keybindings/commands.ts`](../apps/otter-web/src/main/keybindings/commands.ts): its name, its
default keys and the one scope it works in. Settings → Keybindings lists that catalog in the groups
it's written in, `?` shows the part that would run now (`activeKeybindings`), and
[TanStack Hotkeys](https://tanstack.com/hotkeys) matches the keys.

A command runs when all of these hold:

- **Its scope is on.** `useHomeCommands` turns on the scope of the module on screen. A part of a
  module turns on its own with `useCommandScope("mail.search")` while mounted, and needs its
  module's too.
- **Its pane has the keyboard.** A module's commands stop once you click or focus a side panel or a
  composer (`data-keyboard-pane`, `data-composer`), and resume when you return or it closes.
- **Something runs it.** `useCommandHandlers({ "message.archive": … })`, in the component that can.
  Return `false` to leave the key its usual action.
- **Nothing covers it.** A dialog, a menu or a text field keeps its keys, unless the command says
  `overOverlays` or `typing`.

To add one, declare it in the catalog and handle it where it acts. Don't listen for keys on
`window`: `scripts/architecture.test.ts` refuses it. A key that belongs to one focused control stays
in that control's `onKeyDown`.

What's saved is the commands you changed, each with all its keys.

## Adding an extension

Choose the smallest set of contributions the work needs. Start with the
[public SDK](../packages/extension-sdk). The [standalone example](../examples/linear-extension)
declares a connection, commands, a message action, agent tools and a module. A reviewed
directory, a private desktop feed and a development import all use the same release format.

### Who decides what runs

| Host                                      | Who selects the extension                                                | Where permission comes from                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Desktop and web                           | The user installs from a supported catalog in Settings.                  | The signed-in account on this computer or in this browser profile grants access. |
| Otter Mail and Otter Agents for iPhone    | Maintainers choose each app's packages at build time.                    | The user connects supported services and grants access in the app.               |
| OpenClaw, Hermes and other external hosts | The operator installs a [companion](gateway-companions.md) on that host. | The host and the Otter user control their respective permissions.                |

The platform list describes where a package can run. It never requests an install.
The phone apps have no catalog operations. A connected agent can request a granted tool
through a running Otter client without installing the extension on the agent's gateway.

### External API policy

Each build accepts exactly one external `apiVersion`. Bump it when the contract breaks.
Update the schemas, SDK, generated references, bundled packages, examples and reviewed
catalog together. Until we explicitly adopt a compatibility policy, remove superseded
formats in the same change. External authors may have to rebuild immediately.

The package release number identifies an immutable artifact. An update or rollback can
choose another trusted package release only when it implements the current API. This rule
is specific to extensions. Installed apps, account data and relay protocols have their own
lifetimes.

### Installable contributions

The SDK defines inspectable data. Otter supplies the UI, storage and operations. API v1 supports
local lists with named connections. The host checks the digest, publisher namespace, version,
platform, grants and supported actions before projecting contributions into the registry. It
runs no downloaded scripts. A package cannot request a raw access token, execute arbitrary
network requests or inspect other extensions' data.

- [Directory](../packages/runtime/src/catalog/directory.ts) verifies releases and decides
  which remain trusted. [Lifecycle](../packages/runtime/src/catalog/lifecycle.ts) owns install,
  enablement, grants, updates, rollback, revocation and removal.
- [Operations](../packages/runtime/src/catalog/operations.ts) check the account copy and
  revision. [Actions](../packages/runtime/src/catalog/actions.ts) validate the selected
  connection and invocation. Mail supplies a narrow subject lookup. Agents discover only
  the granted tools and confirm changes through their normal approval path.
- [CatalogHost](../apps/otter-web/src/main/extensions/catalog/host.tsx) installs and disposes
  the active view contributions. Storage and permissions stay local to the account copy.
  Synced preferences cannot install or authorize an extension elsewhere.

The renderer and agent tools share a [registration key](../packages/extension-sdk/src/host.ts)
for the account copy, activation and named connections. Editing a list changes its revision
while keeping open forms and tool handles valid. A grant change, update or connection change
retires the affected registrations. The host checks access again when an approval arrives.

See [authoring](extension-authoring.md) for a package you can build outside the repository,
and [installing and managing extensions](extensions.md) for host support and permission choices.

### Bundled implementations

A capability needing provider credentials, native APIs, arbitrary backend operations or a
custom React view requires review and ships with the app.

1. Add `extensions/<id>` as `@otter/extension-<id>`. Export `./manifest` and the entry points
   used on each target. Declare stable contribution IDs, titles, data use, platforms and any
   gates. A package can supply several kinds of contribution.
2. Use the [backend](../packages/core/src/extension-kit.ts), [desktop](../apps/otter-desktop/src/extension-kit.ts),
   [renderer](../apps/otter-web/src/main/extensions/kit.ts) and [mobile](../packages/mobile/src/extension-kit.ts)
   kits. Keep portable models and form logic in `shared/`. Use typed Effect operation tables
   for calls. Guard account-bound operations with the initiating account copy.
3. Register declared providers, agent types and tools during `activate(context)`. Attach
   cleanup to its scope. Put enabled-only background work in `start`. The
   [runtime](../packages/runtime/src/extensions.ts) reserves IDs, withdraws inactive
   contributions, invalidates late callbacks and rolls back failed activations.
4. Add the package to each consuming app's dependencies. Run `pnpm extensions:sync` and
   include the generated files. [Generation](../scripts/extensions.ts) uses manifest order.
   Desktop prefers `./desktop` over `./core`. Web and phones load compatible core contributions.
   The renderer and Otter Agents use separate UI registries. A phone can show a desktop
   agent's icon even when it cannot start the agent.
5. Check the [desktop](../apps/otter-desktop/src/extensions.ts), [web](../apps/otter-web/src/web/extensions.ts),
   [Mail](../apps/otter-mail-mobile/src/extensions.ts) and [Agents](../apps/otter-agents-mobile/src/extensions.ts)
   backend lists and the [renderer](../apps/otter-web/src/main/extensions/builtins.ts) and
   [Agents phone](../apps/otter-agents-mobile/src/agents/builtins.ts) UI lists. The
   [release planner](../scripts/release-plan.ts) follows package dependencies and target entry points.

## Checking the boundaries

Run `node --test scripts/architecture.test.ts scripts/privacy.test.ts scripts/extensions.test.ts scripts/extension-catalog.test.ts`
from the repository root. These checks cover portable imports, package cycles, kit boundaries,
manifest consistency and registry drift. Run `pnpm typecheck`, `pnpm lint`, `pnpm fmt` and
`pnpm test` as well. Use [local fixtures](development.md), test every affected host and follow
the [gateway checks](development.md#agent-gateways) for gateway changes.
