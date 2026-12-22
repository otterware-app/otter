import * as Effect from "effect/Effect";
import type { LedgerResult } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Feed, PendingLine } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";

import { type FeedAccess } from "./store.ts";

/** What the ledger keeps of each bank connection. `feeds.ts` is what syncs them. */
export function feedStore(core: Core) {
  const { newId, accountState, accounts, usable } = core;

  function toFeed(row: Rows.Feed): Feed {
    return {
      id: row.id,
      accountId: row.account_id,
      bank: { name: row.bank_name, country: row.bank_country },
      status: row.status,
      error: row.error,
      lastSyncedAt: row.last_synced_at === null ? null : new Date(row.last_synced_at).toISOString(),
      validUntil: new Date(row.valid_until).toISOString(),
      historyFrom: row.history_from,
      pending: row.pending,
    };
  }

  const feeds = Effect.fnUntraced(function* (): LedgerResult<Feed[]> {
    const sql = yield* SqlClient;
    return Rows.feed(yield* sql`SELECT * FROM ledger_feeds ORDER BY rowid`).map(toFeed);
  });

  /** What a sync needs of a connection: the provider's names for it, never sent to the app. */
  const feedAccess = Effect.fnUntraced(function* (id: string): LedgerResult<FeedAccess | null> {
    const sql = yield* SqlClient;
    const row = Rows.feed(yield* sql`SELECT * FROM ledger_feeds WHERE id = ${id}`)[0];
    return row
      ? {
          ...toFeed(row),
          session: row.session,
          remote: row.remote,
          currency: (yield* accountState(row.account_id))?.currency ?? "EUR",
        }
      : null;
  });

  /** A consent given: the bank account feeds this ledger account. Given again, it replaces the last. */
  const saveFeed = Effect.fnUntraced(function* (input: {
    accountId: string;
    bank: Feed["bank"];
    session: string;
    remote: string;
    remoteHash: string;
    validUntil: number;
  }): LedgerResult<Feed> {
    const sql = yield* SqlClient;
    yield* usable(input.accountId);
    const id = newId();
    yield* sql`INSERT INTO ledger_feeds (id, account_id, bank_name, bank_country, session, remote, remote_hash, valid_until, status)
       VALUES (${id}, ${input.accountId}, ${input.bank.name}, ${input.bank.country}, ${input.session}, ${input.remote}, ${input.remoteHash}, ${input.validUntil}, 'connected')
       ON CONFLICT (remote_hash) DO UPDATE SET account_id = excluded.account_id, session = excluded.session,
         remote = excluded.remote, valid_until = excluded.valid_until, status = 'connected', error = NULL`;
    return toFeed(
      Rows.feed(yield* sql`SELECT * FROM ledger_feeds WHERE remote_hash = ${input.remoteHash}`)[0]!,
    );
  });

  const feedSynced = Effect.fnUntraced(function* (
    id: string,
    result:
      | { at: number; pending: PendingLine[]; historyFrom: string | null }
      | { at: number; error: string; expired: boolean },
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    if ("error" in result)
      yield* sql`UPDATE ledger_feeds SET status = ${result.expired ? "expired" : "failed"}, error = ${result.error} WHERE id = ${id}`;
    else
      yield* sql`UPDATE ledger_feeds SET status = 'connected', error = NULL, last_synced_at = ${result.at}, pending = ${JSON.stringify(result.pending)},
           history_from = COALESCE(MIN(history_from, ${result.historyFrom}), history_from, ${result.historyFrom}) WHERE id = ${id}`;
  });

  const removeFeed = Effect.fnUntraced(function* (id: string): LedgerResult<void> {
    const sql = yield* SqlClient;
    yield* sql`DELETE FROM ledger_feeds WHERE id = ${id}`;
  });

  /** The account a bank account is, by its number, however either writes it. */
  const accountByNumber = Effect.fnUntraced(function* (
    number: string,
  ): LedgerResult<string | null> {
    const plain = (value: string | null) => (value ?? "").replace(/\W/g, "").toUpperCase();
    return (
      (yield* accounts()).find((a) => !a.archived && a.number && plain(a.number) === plain(number))
        ?.id ?? null
    );
  });

  return {
    toFeed,
    feeds,
    feedAccess,
    saveFeed,
    feedSynced,
    removeFeed,
    accountByNumber,
  };
}
