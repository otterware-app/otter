# Architecture

Otter renders from a local cache. The desktop and web apps share a React renderer, and the two
iPhone apps have their own React Native screens. All four use the same client and start the same
backend with a platform and a set of extensions. A mailbox belongs to a provider. The Otter
account owns the copy of the user's settings, linked mailboxes, agents and chats that syncs
through the relay. The desktop app can also run without an Otter account.

## Where a change belongs

| Area                                   | Owns                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [contracts](../packages/contracts/src) | Portable models, operation and event types, wire schemas, module and Lab definitions                         |
| [shared](../packages/shared/src)       | Portable code used across packages, including address rules, account sessions, Drive transfers and reporting |
| [core](../packages/core/src)           | Domain operations, provider calls, local storage, sync and background work                                   |
| [client](../packages/client/src)       | Typed calls, subscriptions, TanStack Query state, the Zustand chat store and logic shared by screens         |
| [extensions](../extensions)            | Built-in capabilities with their own manifest, operations and contributions to the apps                      |
| [apps](../apps)                        | Platform setup, screens, servers, the Drive CLI and the website                                              |

Core and client can both depend on contracts and shared. Neither imports the other. Keep these
four packages portable. Put a new OS capability on the backend's [Platform](../packages/core/src/runtime/platform.ts)
or the client's [host](../packages/client/src/host.ts). Web components use `@otter/ui`, phone
components use `@otter/ui-native`, and the embedded desktop browser lives in `@otter/browser`.

In the renderer, [HomeView](../apps/otter-web/src/main/home-view.tsx) composes the window.
[home](../apps/otter-web/src/main/home) owns routes, commands, panes and their lifetimes.
Keep feature behavior beside its screen in `mail/`, `calendar/`, `agent/` or `browser/`.
Use a named hook for a subscription, interaction or state transition, and a component for an
independently meaningful part of a screen. Keep ordinary calculations in plain functions.
Follow the surrounding kebab-case filenames. Expo route files in each phone's `src/app/`
lead to feature screens. Put behavior needed on both platforms in the client.

## How core runs

[startCore](../packages/core/src/runtime/core.ts) builds one Effect `ManagedRuntime` per backend.
The host layer claims the platform for its lifetime. Only one backend owns a JavaScript runtime
at a time. Await `core.shutdown()` before replacing it or closing its storage.

| Host    | Composition                                                                                                                                                                                                                                                                |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop | [Main](../apps/otter-desktop/src/backend-host.ts) forwards calls from the preload to a [utility process](../apps/otter-desktop/src/backend.ts). Main owns windows, OS integration and process recovery.                                                                    |
| Web     | [One tab](../apps/otter-web/src/web/backend.ts) holds the Web Lock and hosts the [worker](../apps/otter-web/src/web/worker.ts) that owns SQLite on OPFS. [Routing](../apps/otter-web/src/web/worker-host.ts) returns pickers, downloads and replies to the initiating tab. |
| iPhone  | [The mobile host](../packages/mobile/src/start.ts) runs core in the app's runtime. Its bridge copies messages. [Mail](../apps/otter-mail-mobile/src/core.ts) enables mail. [Agents](../apps/otter-agents-mobile/src/core.ts) starts with neither mail nor calendar.        |

Desktop and web start both optional backend modules. Calendar needs mail for mailbox access.
The modules a user chooses to show in the rail are a separate setting.

The [identity layer](../packages/core/src/identity/start.ts) restores the account before the
[mail layer](../packages/core/src/mail/start.ts) loads saved mailboxes. `Layer.provideMerge`
preserves both services for the operation tables. Core activates extensions after binding
those tables and starts background refreshes after the first cache reads get a head start.

Within [core/src](../packages/core/src), put work in the domain that owns the state.

- **mail** owns accounts, providers, protocols, SQLite storage, sync, drafts and delivery.
  Keep the cache readable while sync catches up. Respect each provider's capabilities.
- **calendar** owns calendar windows, events, edits, invitations and reminders.
- **agents** owns providers, sessions, tools, chats, turns and Scheduled. Tools call the
  relevant domain's operations or queries. They share the renderer's validation and write rules.
- **identity** owns the Otter account, its local copy, linked mailboxes, realtime connection,
  service sessions and durable outbox. **preferences** owns settings, keybindings and UI choices.
- **support** owns diagnostics and error reporting. **runtime** assembles the domains, owns
  routing and supplies lifecycle and storage helpers. Keep routing out of domain code.

The [relay](../apps/otter-server/src) handles account sync, mailbox notifications and realtime
delivery. [Accounts](../apps/otter-accounts-server) owns shared identity. Drive and Accounting
have separate servers. Preserve existing user IDs, sessions, storage locations and wire names.
See [shared identity](shared-identity.md) and [the contributor guide](../AGENTS.md) for deployment
and data isolation rules.

## Adding an operation

Follow `gmail:getMessage`. The `gmail:` prefix serves all mail providers.

1. Define the parameter object and result in [MailOperations](../packages/contracts/src/mail-operations.ts).
   Use the value the caller receives. [DomainOperations](../packages/contracts/src/operations.ts)
   maps each domain to its interface and derives the typed channel names.
2. Validate the incoming payload in the owning [operation](../packages/core/src/mail/operations/reading.ts).
   Return an Effect and include it in the [mail table](../packages/core/src/mail/operations/mail.ts).
   Core binds the table once. Only a new domain needs a new binding in `runtime/core.ts`.
3. Expose a method on [mailApi](../packages/client/src/mail/api.ts). The [bridge](../packages/client/src/bridge.ts)
   provides `ipc` for Promise callers and `request` for Effect callers. Keep query keys, invalidation
   and optimistic updates in the client. A [tool](../packages/core/src/agents/tools/mail-reading.ts)
   can call the same operation directly in core.
4. For a change other views need to see, declare its payload in [Events](../packages/contracts/src/events.ts).
   Use `broadcast` in core and `listen` in the client. Dispose the returned subscription with
   its owner. A call returns its result directly. Events describe changes.
5. Test the operation, malformed input, client cache behavior and any relevant race. Keep
   desktop-only calls in the shell or desktop backend contracts and their host handlers.

## Lifetimes and failures

Use Effect for work that needs resource ownership, interruption, concurrency limits or recovery.
Keep SDKs, React, TanStack Query and platform callbacks at their natural boundaries.

- Wrap throwing work in `evaluate` and Promise APIs in `attempt`. Pass the provided abort signal
  when the API supports cancellation. Interrupting a waiter can leave the underlying Promise
  running. Capture the backend, account copy or mailbox session before awaiting it. Recheck
  ownership before publishing, writing, reverting or retrying, including after a reconnect.
- Acquire resources with their release action. Use [scoped subscriptions and background jobs](../packages/core/src/runtime/background.ts)
  for work that ends with the backend. A request can end before a refresh. A component can
  unmount before a response. Keep timers, listeners and cache updates with the right owner.
- Use `backendCache` for state that dies with a backend and `localState` for serialized device
  snapshots published after persistence. Serialize conflicting changes by their affected keys.
  [Accepted writes](../packages/core/src/runtime/writes.ts) can outlive a caller's deadline.
  Track and drain them on shutdown. Lost confirmation of a send is an uncertain outcome.
  Never blindly retry it.

## Account and mailbox ownership

The Otter user, the device's copy of that user's data and a connected mailbox have different
lifetimes. Choose the narrowest owner that can change the result.

- Use the opaque `accountDataId` for account-specific queries, pending edits and events.
  A 401 hides the copy while keeping its outbox for the same user's return. Explicit sign-out
  or a change of user discards it. Keep signed-in preferences in the account copy and standalone
  choices on the device. [Account sync](../packages/core/src/identity/account-sync.ts) groups
  related gateway settings and credential changes for replay. Pending secret values stay in
  the platform's secret store, referenced by the outbox.
- A mailbox ID can outlive a login or a change of IMAP server. Use
  [mailboxPrincipal](../packages/contracts/src/mail.ts) and
  [useMailboxSelection](../packages/client/src/mail/selection.ts) for selections. Capture a
  mailbox session for work that might finish after disconnect. Bind SQLite handles and prepared
  statements to the backend with [databaseFor](../packages/core/src/runtime/sqlite.ts).
- An open draft also has a revision. Carry it through saving, sending and discarding. On a
  conflict, keep the user's edits available and let them decide which version to use. Check
  both the saved draft and the outgoing submission when reconciling an uncertain send.

## Adding an extension

1. Create `extensions/<id>` as `@otter/extension-<id>`. Put the [manifest](../packages/contracts/src/extensions.ts)
   in `package.json` under `otter`, export `./manifest` and declare the entry points the package
   supplies. Use `kind`, `platforms`, `order` and optional module, Lab or entitlement gates.
   Declare workspace IDs and titles in `contributes.workspaces` so routing can discover them.
2. Put portable call types in the extension's `shared/` folder. [Translation](../extensions/translation)
   pairs `ExtensionOperations<TranslationCalls>` with `clientFor<TranslationCalls>()`. Export
   operations on the core contribution. Register tools or the extension's own agent during
   `activate(context)`. Attach cleanup to its scope. If activation fails, core rolls back
   the contribution and continues with the remaining extensions.
3. Use the public extension kits for [core](../packages/core/src/extension-kit.ts),
   [desktop](../apps/otter-desktop/src/extension-kit.ts), [renderer](../apps/otter-web/src/main/extensions/kit.ts)
   and [mobile](../packages/mobile/src/extension-kit.ts). Keep view code in `ui/` or `mobile/`.
   An extension can share client logic across its views. Keep other extensions and app internals
   behind their public boundaries.
4. Add the package to the dependencies of each app that ships it and run `pnpm extensions:sync`.
   [The generator](../scripts/extensions.ts) writes the six registries in manifest order. Desktop
   prefers `./desktop` over `./core`. Web and phones load compatible core contributions.
   The renderer and Otter Agents use separate UI registries. A phone can show a desktop
   agent's icon even when it cannot start the agent. Include generated files with the change.
   The [release planner](../scripts/release-plan.ts) reads the same phone dependencies.

The generated backend lists are in [desktop](../apps/otter-desktop/src/extensions.ts),
[web](../apps/otter-web/src/web/extensions.ts), [Otter Mail](../apps/otter-mail-mobile/src/extensions.ts)
and [Otter Agents](../apps/otter-agents-mobile/src/extensions.ts). The UI lists are in the
[renderer](../apps/otter-web/src/main/extensions/builtins.ts) and
[Otter Agents](../apps/otter-agents-mobile/src/agents/builtins.ts).

## Checking the boundaries

Run `node --test scripts/architecture.test.ts scripts/extensions.test.ts` from the repository root.
These checks cover portable imports, runtime cycles, kit boundaries, relative test doubles and
registry drift. Run `pnpm typecheck`, `pnpm lint`, `pnpm fmt` and `pnpm test` as well.
See [development](development.md) for local fixtures and [gateway checks](development.md#agent-gateways).
