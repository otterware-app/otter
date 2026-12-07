# Otter Accounting server

https://accounting.otterware.app, a Cloudflare Worker: Otter Accounting's API. It has no pages
and no sign-in of its own. The Accounting plugin in Otter (`extensions/otter-accounting`) is its
client; the API's schemas are in `packages/contracts/src/accounting.ts`.

**Not deployed yet.** `wrangler.jsonc` has a placeholder D1 id; see [First deploy](#first-deploy).

## How it is laid out

- **A directory in D1** (`src/directory.ts`, `migrations/`): users, sessions, workspaces and who
  is a member of each as what (`owner`, `editor`, `viewer`). It holds no line of any ledger.
- **A ledger per workspace**, each in its own Durable Object's SQLite (`src/workspace.ts`,
  `WorkspaceLedger`, named by the workspace's id). Personal and Holding can't leak into each
  other: no query here can name another workspace's rows, and export, restore and delete are of
  one object. The ledger itself is `@otter/ledger` (`packages/ledger`): its schema, the change
  log, imports, queries and export, and the workspace's routes over it (`handleLedgerRequest`).
  The Worker checks who asks and as what, then hands the request to the object with that in a
  header (`x-otter-ledger`) only it sets.
- **Sessions** (`POST /api/auth/suite-session`): the relay sends the Otter session's token
  (`POST /v1/accounting/session` there); this Worker asks Otter Accounts whose it is
  (`OTTER_AUTH_URL`'s `/get-session`) and answers a session of its own, kept as a hash, which
  ends with the Otter session and within the hour either way: that hour is how long a signed-out
  Otter session can still reach Accounting.

## The ledger's rule

A statement's line is a fact: its day, amount and words are never rewritten. What someone decides
about it (merchant, category, splits, note, tags) is a layer over it, and every change to
anything is written to an append-only log, a batch per request. The log is the history of
corrections, what Undo reverses (by writing the reverse as a new batch, leaving alone what has
changed again since), and what sync and webhooks will read (`GET …/changes?since=`). Amounts are
integers in the currency's minor unit.

Schema changes are migrations in `packages/ledger/src/sql.ts`, run by each object when it next
wakes: a migration only adds, so an object still on the last schema keeps working until then.

## API

All under `/api/v1`, with `Authorization: Bearer <session>`:

| Route                                      | What                                                         |
| ------------------------------------------ | ------------------------------------------------------------ |
| `GET, POST /workspaces`                    | yours (a first Personal one is made), a new one              |
| `GET, PUT, DELETE /bank`                   | your own Enable Banking application, for what you own        |
| `PATCH, DELETE /workspaces/:id`            | rename; delete with its ledger (owner)                       |
| `GET …/overview`                           | accounts with balances, balances by currency, uncategorized  |
| `GET, POST …/accounts`, `PATCH …/:id`      | accounts; archive with `archived`                            |
| `GET, POST …/categories`, `PATCH …/:id`    | two levels of categories                                     |
| `GET, POST …/tabs`, `PATCH …/:id`          | money owed: who, and what their entries add up to            |
| `GET …/entries`                            | filter, search, sort, page (`cursor`), totals of all matches |
| `POST …/entries`                           | a manual entry; its `key` makes a retry add it once          |
| `PATCH …/entries`                          | set category, merchant, note, tags or splits on many         |
| `GET, PATCH, DELETE …/entries/:id`         | one entry with its history; a manual entry's own facts       |
| `POST …/imports/preview`, `POST …/imports` | which lines the ledger already holds; add the rest (`key`)   |
| `GET …/imports`, `GET …/history`           | imports; batches, newest first                               |
| `GET …/proofs`, `POST …/proofs?name=`      | proofs; keep a file (the body) as one, on `entry` if given   |
| `GET …/proofs/:id/content`, `DELETE …/:id` | a proof's file; remove it from the workspace and its entries |
| `PATCH …/proofs/:id`                       | what a proof says: its total, day and issuer (`says`)        |
| `GET, POST …/proof-matches`                | waiting proofs with the entry each looks to be for; match    |
| `GET …/forecast?days=`                     | what recurs, what's expected, each account's balance ahead   |
| `PATCH …/recurring/:id`                    | stop expecting a series (`off`), or expect it again          |
| `GET …/banks?country=`                     | the banks that can be connected                              |
| `GET, POST …/feeds`                        | bank connections; start one (answers the bank's consent URL) |
| `POST …/feeds/sync`, `DELETE …/feeds/:id`  | sync now; disconnect (ends the consent at the bank)          |
| `GET, POST …/rules`, `DELETE …/:id`        | rules that decide new entries; one may decide the past too   |
| `POST …/rules/preview`                     | what a rule would match, before it exists                    |
| `GET, POST …/transfers`                    | entries that look like one transfer; pair them               |
| `DELETE …/transfers/:id`                   | unpair                                                       |
| `POST …/transfers/counterpart`             | add an entry's other side to an account and pair them        |
| `POST …/undo`                              | reverse a batch                                              |
| `GET …/changes?since=`                     | the change log                                               |
| `GET …/export?format=csv\|json`            | the entries a filter matches; or the whole workspace         |

Errors are `{ error: { code, message } }`. A workspace you aren't a member of reads as not there.

## Proof

A proof's file is kept by this Worker in R2 (`PROOF`), under `<workspace>/<sha256>`: once per
workspace however often it's sent. Its description (name, type, size, hash, where it came from)
is in the workspace's ledger, attached to entries through the change log like any other
decision. The file is served only to the workspace's members, as an attachment and never as a
page of this origin. Removing a proof leaves its file (it comes back with Undo); deleting the
workspace deletes its files. A retention period, and purging what was removed, are not built.

## Bank connections

Through [Enable Banking](https://enablebanking.com/docs/api/reference/) (`src/enable-banking.ts`),
the licensed provider, as **each Otter account's own application**: Otterware has none. A user
registers one with Enable Banking (free for their own accounts) and brings its id and private
key once (`PUT /bank`); every workspace they own connects through it, and a member of a workspace
connects through its owner's. The key is checked with Enable Banking, sealed with `SECRETS_KEY`
for that account alone (`src/seal.ts`: AES-GCM, the user's id as additional data) and kept in the
directory (`bank_application`); it is never sent back. The Worker hands the owner's application
to the workspace's object with each request that needs it, and each request to Enable Banking
carries a JWT signed with it. Removing it (`DELETE /bank`) first ends the connections of every
workspace the account owns. Read only: it asks for balances and transactions.

1. The app asks `POST …/feeds` with a bank. The Worker keeps a `consent` row (the state, who
   asked, for which workspace) and the provider answers the bank's own page.
2. The user consents there, and the bank sends their browser to `/api/feeds/callback` with a code
   and the state. The state is taken once, the workspace's object trades the code for a session,
   and each account of the consent feeds a ledger account: the one with its IBAN, else a new one.
3. The first sync asks for as much history as the bank gives. The schedule (`0 */6 * * *`: four
   times a day, as often as PSD2 lets accounts be read with nobody there) then asks each
   workspace that has connections for the last week again. Booked lines go in as a statement's
   do, known by the bank's `entry_reference`; pending ones are kept beside the ledger and
   replaced at each sync.
4. A consent that has ended marks the connection `expired` and isn't tried again until the user
   reconnects. Disconnecting ends the session at Enable Banking.

The provider's names for a consent (the session, the account's uid) stay in the workspace's
object and are never sent to the app. The orchestration is `@otter/ledger`'s `feeds.ts`, over a
`BankProvider`; the made-up server gives it a made-up bank.

The server needs one secret for this, `SECRETS_KEY` (any long random text): without it no key
can be kept, and bringing an application says so. Changing it makes every kept key unreadable
(each owner brings theirs again). **The provider has only been run against a stand-in for Enable
Banking's API, written from its reference: try a sandbox application before a real bank.**

## Run and test

```sh
pnpm --filter @otter/otter-accounting-server test       # the Worker in Miniflare: real D1 and Durable Objects
pnpm --filter @otter/ledger test                        # the ledger on Node's SQLite
pnpm --filter @otter/otter-accounting-server typecheck
```

`pnpm dev:fake` needs none of this: the plugin's made-up server
(`extensions/otter-accounting/fake`) runs the same ledger in the app's own database.

## First deploy

Nothing here is created yet. In order:

1. `wrangler d1 create otter-accounting`, and put its id in `wrangler.jsonc`.
2. `wrangler r2 bucket create otter-accounting-proof`.
3. `pnpm --filter @otter/otter-accounting-server run deploy` (migrations, then the Worker with its
   `WorkspaceLedger` class and the `accounting.otterware.app` custom domain).
4. `wrangler secret put SECRETS_KEY` (any long random text): it seals the Enable Banking keys
   users bring.
5. Deploy the relay, which gains `ACCOUNTING_ORIGIN` and `/v1/accounting/session`.
6. Add a Workers Builds trigger for this app, as the other Workers have.
7. Let released apps have the module: remove the development-only checks (`available` in
   `extensions/otter-accounting/ui/index.tsx`, and the shells' extension lists).

## Not here yet

The receipt address, reading a receipt (merchant, date, total) and matching it to entries, the
review inbox, scoped keys, webhooks and roles beyond the owner come with their own steps. FX fees aren't split out of a bank's lines yet (the original amount and rate are
kept in the line's own row), and a reversed line is whatever the bank books for it. Deleting an Otter account doesn't yet delete its workspaces:
Otter Accounts must tell this Worker, as it tells Drive, before anyone but its author uses it.
