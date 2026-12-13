# Otter Accounting feature boundary

Otter Accounting (https://accounting.otterware.app) is the Otter account's: it has no sign-in of
its own. It does not own mailbox sync, mail storage, Otter account preferences, relay data or
Drive's documents. Opening Accounting, searching from ⌘K and using its agent tools can start
requests. When enabled, Accounting also retries queued entries at startup, on resume and when
it comes back online. A statement is read on the device. Only its lines are sent into the
workspace the user is in, seen only by that workspace's members.

## Owned modules

- `packages/contracts/src/accounting.ts`: the API's schemas and types (workspaces, accounts,
  categories, entries, changes, imports, exports).
- `packages/ledger` (`@otter/ledger`): the ledger over any SQLite, and a workspace's routes over
  it. Statement lines are facts that are never rewritten; what's decided about them is a layer;
  every change is a batch in an append-only log, which Undo reverses. `store.ts` is the rows
  and that log, `core.ts` the ledger over it, and each part has its file (`proofs.ts`,
  `transfers.ts`, `tabs.ts`, `feed-store.ts`, `recurring.ts`, `export.ts`), put together in
  `ledger.ts`. `forecast.ts` is what
  recurs in the booked lines and where it takes each account: a pure function of them, kept
  nowhere, but for the series the user turned off.
- `apps/otter-accounting-server`: the Worker (its README): a directory in D1, a ledger per
  workspace in its own Durable Object, sessions from Otter Accounts through the relay.
  Bank connections are its `feeds.ts`, over a `BankProvider` made from the workspace owner's own
  application (one per Otter account, kept in the directory; Otterware has none): Enable Banking on the server
  (`apps/otter-accounting-server/src/enable-banking.ts`, the key sealed by `seal.ts`), a made-up
  bank in the extension's fake.
- `apps/otter-server/src/account-routes.ts` trades the Otter session for Accounting's through
  `POST /v1/accounting/session`. Accounting's `suite-session` endpoint checks the token with
  Otter Accounts through `packages/shared/src/accounts-session.ts`, as Drive does.
- `extensions/otter-accounting` (`@otter/extension-otter-accounting`), a built-in extension, on
  Mac, Linux and web:
  - `package.json`: its manifest (`otter`): category `accounting`, kind `module`, contributing
    the `accounting` workspace. It is a Lab and opt-in: `lab: "modules:accounting"`
    (`LAB_FLAGS` in contracts' `flags.ts`) and `defaultEnabled: false`, so it is on once the
    user turns on the Lab and then the module in Settings → Modules. The flag's `visibility` is
    `nightly`: not stable, while deleting an Otter account doesn't delete its workspaces.
  - `core/index.ts` exports the `otterAccounting:*` operations typed by `shared/operations.ts`.
    Activation registers the agent tools and scopes account, connection and resume listeners
    to the backend. `core/accounting.ts` uses `serviceSession` from `@otter/core/extension-kit`
    to share session exchanges and store credentials in the platform's secrets. `exportFile`
    saves through `userFiles.save` in the originating window. `addEntry` queues an entry when
    Accounting is unreachable and retries it with the same idempotency key. `core/local.ts`
    stores the outbox and last seen lists by Otter account. `core/tools.ts` contributes three
    read-only tools (`list_ledger_accounts`, `search_ledger_entries`, `get_ledger_forecast`).
    It also contributes `list_receipts_to_match`, `get_receipt` for reading a file and
    `describe_receipt` for the user to confirm what the agent read.
  - `shared/`: `api.ts` (only `otterAccounting:*` calls, through `@otter/client`), `hooks.ts`
    (TanStack Query), `filters.ts` (places, periods, the category tree), `money.ts`, and
    `import/`: reading a statement (`table.ts`: delimited text and workbooks; `coda.ts`: Belgian
    CODA; `mapping.ts`: which column is which, guessed then corrected).
  - `ui/workspace.tsx` assembles the main area and its title bar. `ui/sidebar.tsx` shows the
    workspace picker, accounts and money owed. `ui/place.ts` describes the location.
    `ui/ledger/ledger.tsx` owns the ledger, `ui/entry/entry-panel.tsx` the selected entry and
    `ui/forecast.tsx` the forecast. `ui/dialog-state.ts` and `ui/dialogs/host.tsx` coordinate
    dialogs in `ui/dialogs/`, including `proofs-dialog.tsx`, `bank-dialogs.tsx`,
    `rule-dialogs.tsx` and `import-dialog.tsx`. `ui/search.ts` contributes ⌘K results and
    commands, `ui/settings.tsx` the Settings page and `ui/glyph.tsx` the glyph.
  - `fake/`: the made-up Accounting for `pnpm dev:fake`: the same ledger in the app's own
    database, seeded with a Personal and a Holding workspace. The shells install it beside
    core's made-up services.

## What the platform gained for it

- `packages/contracts/src/extensions.ts` defines the `accounting` category, which
  `apps/otter-web/src/main/settings/settings-search.ts` maps to Settings → Accounting. The
  manifest and workspace supply the rail module and its row in Settings → Modules through
  `apps/otter-web/src/main/modules/registry.ts`. The renderer reads the UI contribution from
  the generated `apps/otter-web/src/main/extensions/builtins.ts`.
- `ExtensionContext.registerTools`: an extension adds tools every agent gets beside Otter's own
  while the user has the extension on (its module, lab and entitlement: core's
  `isUserExtensionEnabled` in `runtime/modules.ts`). `packages/core/src/runtime/extensions.ts`
  registers them through `packages/core/src/agents/tools/contributed.ts` for the backend's
  lifetime. They reach the agents the app runs
  (Claude, Codex, through its MCP server). A gateway's agent (OpenClaw) is lent only the tools
  its gateway plugin declares, which don't include these yet.

## Removing it

Delete `extensions/otter-accounting`, `packages/ledger`, `apps/otter-accounting-server` and
`packages/contracts/src/accounting.ts` with its export. Remove the corresponding package
dependencies and run `pnpm extensions:sync` to regenerate the desktop, web and UI lists.

Remove the `installFakeAccounting` calls in `apps/otter-web/src/web/platform.ts` and
`apps/otter-desktop/src/backend.ts`, the relay's `/v1/accounting/session` and `ACCOUNTING_ORIGIN`,
and the fake route in `packages/core/src/fake/relay.ts`. Remove the `modules:accounting` flag
in `LAB_FLAGS`, the `accounting` extension category and its entry in `settings-search.ts`,
this page and its section in `docs/features.md`.
