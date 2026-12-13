# Connections

A **connection** is one configured sign-in to a service. A **provider** knows how to list and
manage its connections. A **resource** describes what an individual connection grants and
what Otter currently uses. A **module** gives people a place to work with those resources.
One Google connection can feed both Mail and Calendar. Adding a second Google account creates
a second connection with its own grants.

Keep a capability in the product that owns it. A new Calendar view belongs in
`extensions/calendar/ui/`. A new calendar service can supply the existing Calendar resource.
Give a service its own package when it can be installed, configured or disabled independently.
For the wider structure, see [Architecture](architecture.md).

## Find the owner

| Concern                                                     | Where to start                                                                                      |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Public inventory, actions and resource grants               | [Contract](../packages/contracts/src/connections.ts)                                                |
| Sign-in, authorization changes, cleanup and device sessions | [Connections](../packages/runtime/src/connections/accounts.ts)                                      |
| Provider registration, namespaced IDs and owner checks      | [Registry](../packages/runtime/src/connections/registry.ts)                                         |
| Mailbox links and account synchronization                   | [Linked accounts](../packages/runtime/src/connections/linked-accounts.ts)                           |
| Resource callbacks for sync, relay events and cleanup       | [Mail](../extensions/mail/core/resource.ts) and [Calendar](../extensions/calendar/core/resource.ts) |
| Connection accounts, inventory and reauthorization in React | [Client](../packages/client/src/connections.ts)                                                     |
| Settings → Accounts                                         | [Accounts pane](../apps/otter-web/src/main/settings/accounts-pane.tsx)                              |
| Inventory exposed to an agent                               | [list_connections](../extensions/agents/core/tools/connections.ts)                                  |

## One inventory

`connections:list` and the read-only agent tool `list_connections` call the same
[inventory function](../packages/runtime/src/connections/operations.ts). It combines registered
providers with authorized installations from the local catalog. Agents see an installation's
connection names only while its read or write tool grant is active. Each row has an ID, provider,
title, label, sign-in state, source and resources. A resource reports its grant, whether it is
enabled, and any operations that still need permission. Keep tokens, pairing material and
provider settings out of these rows. Listing a gateway reads its last checked state and never
opens a socket or starts an agent.

`connections:providers` answers a different question. It lists the services and actions the
current host can offer when setting up a connection. A Calendar-only host offers Calendar
for Google and Microsoft. It leaves any existing Mail grant intact and never changes the
Mail preference on another device. If Microsoft sign-in is unavailable, an existing account
can still be removed.

| Provider                   | Identity and ownership                                                                                    | Resources                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Google or Microsoft        | The existing account address. Tokens stay with the device's OAuth adapter.                                | Mail and Calendar independently     |
| IMAP, including iCloud     | The account address. The password stays in the device's secrets store.                                    | Mail                                |
| Todoist                    | `todoist:device`. One credential per local account copy.                                                  | Tasks                               |
| OpenClaw, Hermes or varys  | The provider ID and configured agent ID. Each agent owns its settings, synced secrets and device pairing. | Agent                               |
| Installed catalog provider | The extension ID and installation's connection ID. The catalog owns its grants and removal.               | The provider's authorized resources |

The Otter account identifies the owner of the synchronized copy. Drive and Accounting use it
directly. A From address in Mail is part of an account. Choosing another From address never
creates another sign-in.

The built-in providers derive their rows from `accounts.json` and the live sign-ins.
Preserve existing addresses, relay keys, mailbox preferences and device token formats. The same
address cannot currently belong to Google and IMAP simultaneously. Other providers receive
their own local IDs and the registry adds the provider prefix for consumers.

## Grants and lifetimes

1. A host running Mail or Calendar opens the account store and OAuth adapters once. Each
   product registers its own callbacks. Calendar can start with `modules: ["calendar"]`,
   read `connections:accounts`, and sync directly with Google Calendar and Microsoft Graph.
   It needs neither Mail's IPC handlers nor its message tables. Mail and Calendar share
   Microsoft's per-account request budget.
2. On sign-in, `servicesToAsk` combines the services requested with those already granted to
   the same account. The provider's returned scopes determine the recorded grants. If the
   provider omits scopes, the requested services apply. An absent `services` field on an
   older account means all services offered by that provider. An empty list means none.
3. A provider can refuse one operation within a service. For example, Google can allow
   events while denying the calendar list. The [access tracker](../packages/runtime/src/connections/access.ts)
   remembers this per account and sign-in generation. Show the consequence and an Allow
   action. A stale refusal cannot undo a successful reauthorization.
4. The synchronized preferences `mail:mailboxes` and `calendar:off` determine which resources
   to use. Hiding a workspace in the rail leaves its resources and agent tools available.
   Disabling the package stops its jobs and withdraws its contributions. Re-enabling it
   starts one set of jobs for the resources that still have permission.
   [Mail reads and watches](../extensions/mail/core/activity.ts) belong to a child scope
   of the connection. Turning Mail off or losing its grant leaves Calendar and the shared
   sign-in intact. Calendar owns its own sync, reminders and upcoming-event list.
   Local scheduled sends wait until Mail is enabled again. Already submitted sends keep
   their receipts, and messages held by a provider remain scheduled there.
5. The registry checks the initiating local account copy before acting and after waiting.
   A provider must also guard delayed work before it saves credentials or publishes results.
   An expired session retains its copy for a same-owner reconnect. Switching owners gets a
   fresh copy. Device-only secrets stay out of SQLite and the relay outbox.
6. Removing a connection stops the resources it supplied, retires the device session and
   removes cached data. Each domain registers its local cleanup even on hosts that leave
   its services off. A Calendar-only session can therefore remove old Mail schedules and
   a Mail-only session can erase previously cached events without starting Calendar.
   A later sign-in to the same address owns a new session. Keep
   provider-specific actions such as pairing, IMAP configuration and removing an agent in
   their existing settings forms.

## Register a bundled provider

Declare the provider under `otter.contributes.connectionProviders` in the package manifest.
The entry has an `id` and `title`. In the core entry point, register the provider once during
activation. The host checks the declared ID and removes the registration on shutdown.

```ts
import type { CoreExtension } from "@otter/core/extension-kit";
import { manifest } from "../manifest.ts";
import { provider } from "./provider.ts";

export default {
  manifest,
  activate({ registerConnectionProvider }) {
    registerConnectionProvider(provider);
  },
} satisfies CoreExtension;
```

In the browser, [connection sign-in](../apps/otter-web/src/web/connection-sign-in.ts) opens a
window at the user's click. The worker checks the owner and merges existing grants before it
asks that exact tab and invocation to navigate. A denied or stale request closes only its own
window. Preserve this order when adding another browser sign-in.

Implement the `ConnectionProvider` interface from `@otter/core/extension-kit`. Return a stable
local ID for each instance from `list`. Declare all supported resource kinds. Supply
`connect`, `check`, `reauthorize` and `disconnect` where they apply. Without a dedicated check,
core looks up the instance in the provider's list. Forward the initiating origin to browser
pickers so the correct tab receives consent. The client sends the public ID, provider and
local owner to connection actions. Core validates them and passes only the local ID and
supported options to the provider.

If listing needs a slow access check, put that work in `prepareList` and let `list` read the
current local snapshot. Core runs up to four provider checks at once. After they finish it
reads the prepared, account and agent snapshots, and drops results from any provider that
stopped or restarted during the request.

See [Todoist](../extensions/todoist/core/index.ts) for a device sign-in and
[gateway connections](../extensions/agents/core/connections.ts) for a provider with multiple
configured instances. Add a Settings contribution when a custom form is necessary. Run
`pnpm extensions:sync` after changing the manifest or app membership.

Downloaded catalog entries use the catalog's declarative capabilities. Installing one does
not execute a bundled provider's activation code. Approvals for installed tools include their
connection and activation. Core rechecks tool availability when a queued change starts and
when the user answers an approval.

## Verify the boundary

[Connection lifecycle tests](../packages/core/src/test/connection-lifecycle.test.ts) run a real
in-memory SQLite backend with disposable providers. They cover Calendar without Mail,
independent grants, disabled resources, reauthorization, removal, owner changes, and parity
between Settings and agents. Also run [access tests](../packages/core/src/test/connections.test.ts),
[relay delivery](../packages/core/src/test/gmail-realtime.test.ts),
[gateway isolation](../packages/core/src/test/agent-isolation.test.ts),
[tool approvals](../packages/core/src/test/agent-tool-approvals.test.ts) and
[Todoist credential tests](../extensions/todoist/core/todoist-auth.test.ts) when changing
ownership or activation. The [Settings tests](../apps/otter-web/src/main/settings/account-connections.test.tsx)
cover delayed consent and profile changes. The [browser tests](../apps/otter-web/src/web/connection-sign-in.test.ts)
and [tab routing tests](../apps/otter-web/src/web/backend.test.ts) exercise consent windows,
redirects and upgrades.
