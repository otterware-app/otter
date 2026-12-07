# Otter Accounting feature boundary

Otter Accounting (https://accounting.otterware.app) is the Otter account's: it has no sign-in of
its own. It does not own mailbox sync, mail storage, Otter account preferences, relay data or
Drive's documents. Requests start only when the user opens Accounting, searches it from ⌘K, or
an agent asks its tools. A statement is read on the device; only its lines are sent, into the
workspace the user is in, seen only by that workspace's members.

## Owned modules

- `packages/contracts/src/accounting.ts`: the API's schemas and types (workspaces, accounts,
  categories, entries, changes, imports, exports).
- `packages/ledger` (`@otter/ledger`): the ledger over any SQLite, and a workspace's routes over
  it. Statement lines are facts that are never rewritten; what's decided about them is a layer;
  every change is a batch in an append-only log, which Undo reverses. `forecast.ts` is what
  recurs in the booked lines and where it takes each account: a pure function of them, kept
  nowhere, but for the series the user turned off.
- `apps/otter-accounting-server`: the Worker (its README): a directory in D1, a ledger per
  workspace in its own Durable Object, sessions from Otter Accounts through the relay.
  Bank connections are its `feeds.ts`, over a `BankProvider` made from the workspace owner's own
  application (one per Otter account, kept in the directory; Otterware has none): Enable Banking on the server
  (`apps/otter-accounting-server/src/enable-banking.ts`, the key sealed by `seal.ts`), a made-up
  bank in the plugin's fake.
- `apps/otter-server`: `POST /v1/accounting/session` trades the Otter session for Accounting's
  (`ACCOUNTING_ORIGIN`'s `suite-session`), beside Drive's.
- `extensions/otter-accounting` (`@otter/extension-otter-accounting`), a built-in extension, on
  Mac, Linux and web:
  - `package.json`: its manifest (`otter`): a `module`, contributing the `accounting` workspace.
    Until its server is deployed it runs in development builds only: `available` in
    `ui/index.tsx`, and the two shells' extension lists. Remove the three checks when it is.
  - `core/`: `index.ts` registers the `otterAccounting:*` handlers and the agents' tools;
    `accounting.ts` is the API's client: the session, asked of the relay and kept in the
    platform's secrets until it lapses; each call; `exportFile` (saved with `userFiles.save`);
    and `addEntry`, which keeps an entry in an outbox when Accounting can't be reached and sends
    it later, once (its `key`). `local.ts` keeps the lists last seen (not searches) and the
    outbox, filed under the Otter account. `tools.ts`: `list_ledger_accounts`,
    `search_ledger_entries` and `get_ledger_forecast`, read-only; `list_receipts_to_match`, `get_receipt` (the file, for
    the agent to read) and `describe_receipt` (what it says, which the user confirms).
  - `shared/`: `api.ts` (only `otterAccounting:*` calls, through `@otter/client`), `hooks.ts`
    (TanStack Query), `filters.ts` (places, periods, the category tree), `money.ts`, and
    `import/`: reading a statement (`table.ts`: delimited text and workbooks; `coda.ts`: Belgian
    CODA; `mapping.ts`: which column is which, guessed then corrected).
  - `ui/`: the workspace (`workspace.tsx`: the sidebar's workspace picker and accounts, the
    ledger with its filters, selection and totals; `entry.tsx`: an entry beside it), the dialogs
    (`dialogs.tsx`: an entry, an account, a workspace, categories, history; `import-dialog.tsx`),
    ⌘K's results and commands (`search.ts`), Settings → Accounting (`settings.tsx`) and the
    glyph (`glyph.tsx`, standing in until the Otterware kit has an Accounting symbol).
  - `fake/`: the made-up Accounting for `pnpm dev:fake`: the same ledger in the app's own
    database, seeded with a Personal and a Holding workspace. The shells install it beside
    core's made-up services.

## What the platform gained for it

- An extension's category can be `module` (contracts' `extensions.ts`): a module of its own,
  whose page in Settings is named after the workspace it contributes. Drive is one too; the
  `drive` category it had alone is gone.
- `ExtensionContext.registerTools`: an extension adds tools every agent gets beside Otter's own
  (core's `extensions.ts`, `services/agent/tools/contributed.ts`). They reach the agents the app runs
  (Claude, Codex, through its MCP server). A gateway's agent (OpenClaw) is lent only the tools
  its plugin declares, which don't include these yet.

## Removing it

Delete `extensions/otter-accounting`, `packages/ledger`, `apps/otter-accounting-server` and
`packages/contracts/src/accounting.ts` (and its export); its lines in the three extension lists
(`apps/otter-desktop/src/extensions.ts`, `apps/otter-web/src/web/extensions.ts`,
`apps/otter-web/src/main/extensions/registry.ts`), the two `installFakeAccounting` calls
(`apps/otter-web/src/web/platform.ts`, `apps/otter-desktop/src/backend.ts`), the
`otterAccounting:exportFile` download channel (`apps/otter-web/src/web/backend.ts`), the relay's
`/v1/accounting/session` and `ACCOUNTING_ORIGIN` (and core's made-up relay's route), and this
page with its section in `docs/features.md`.
