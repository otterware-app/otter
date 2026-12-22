import * as S from "effect/Schema";
import { pendingLineSchema } from "@otter/contracts/accounting";
import { readableItems } from "@otter/shared/schema";
import type { Feed, PendingLine } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";
import { type SqlRow } from "./sql.ts";
import { type FeedAccess, int, text } from "./store.ts";

const readPending = S.decodeUnknownSync(
  S.fromJsonString(readableItems(S.declare(S.is(pendingLineSchema)))),
);
/** What the ledger keeps of each bank connection. `feeds.ts` is what syncs them. */
export function feedStore(core: Core) {
  const { sql, newId, accountState, accounts, usable } = core;

  function toFeed(row: SqlRow): Feed {
    return {
      id: String(row.id),
      accountId: String(row.account_id),
      bank: { name: String(row.bank_name), country: String(row.bank_country) },
      status: row.status as Feed["status"],
      error: text(row.error),
      lastSyncedAt:
        row.last_synced_at === null ? null : new Date(int(row.last_synced_at)).toISOString(),
      validUntil: new Date(int(row.valid_until)).toISOString(),
      historyFrom: text(row.history_from),
      pending: readPending(String(row.pending)),
    };
  }

  function feeds(): Feed[] {
    return sql.all("SELECT * FROM ledger_feeds ORDER BY rowid").map(toFeed);
  }

  /** What a sync needs of a connection: the provider's names for it, never sent to the app. */
  function feedAccess(id: string): FeedAccess | null {
    const row = sql.all("SELECT * FROM ledger_feeds WHERE id = ?", id)[0];
    return row
      ? {
          ...toFeed(row),
          session: String(row.session),
          remote: String(row.remote),
          currency: accountState(String(row.account_id))?.currency ?? "EUR",
        }
      : null;
  }

  /** A consent given: the bank account feeds this ledger account. Given again, it replaces the last. */
  function saveFeed(input: {
    accountId: string;
    bank: Feed["bank"];
    session: string;
    remote: string;
    remoteHash: string;
    validUntil: number;
  }): Feed {
    usable(input.accountId);
    const id = newId();
    sql.run(
      `INSERT INTO ledger_feeds (id, account_id, bank_name, bank_country, session, remote, remote_hash, valid_until, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'connected')
       ON CONFLICT (remote_hash) DO UPDATE SET account_id = excluded.account_id, session = excluded.session,
         remote = excluded.remote, valid_until = excluded.valid_until, status = 'connected', error = NULL`,
      id,
      input.accountId,
      input.bank.name,
      input.bank.country,
      input.session,
      input.remote,
      input.remoteHash,
      input.validUntil,
    );
    return toFeed(
      sql.all("SELECT * FROM ledger_feeds WHERE remote_hash = ?", input.remoteHash)[0]!,
    );
  }

  function feedSynced(
    id: string,
    result:
      | { at: number; pending: PendingLine[]; historyFrom: string | null }
      | { at: number; error: string; expired: boolean },
  ): void {
    if ("error" in result)
      sql.run(
        "UPDATE ledger_feeds SET status = ?, error = ? WHERE id = ?",
        result.expired ? "expired" : "failed",
        result.error,
        id,
      );
    else
      sql.run(
        `UPDATE ledger_feeds SET status = 'connected', error = NULL, last_synced_at = ?, pending = ?,
           history_from = COALESCE(MIN(history_from, ?), history_from, ?) WHERE id = ?`,
        result.at,
        JSON.stringify(result.pending),
        result.historyFrom,
        result.historyFrom,
        id,
      );
  }

  function removeFeed(id: string): void {
    sql.run("DELETE FROM ledger_feeds WHERE id = ?", id);
  }

  /** The account a bank account is, by its number, however either writes it. */
  function accountByNumber(number: string): string | null {
    const plain = (value: string | null) => (value ?? "").replace(/\W/g, "").toUpperCase();
    return (
      accounts().find((a) => !a.archived && a.number && plain(a.number) === plain(number))?.id ??
      null
    );
  }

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
