import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/runtime/effects";
// IMAP avoids Gmail API quota during initial sync but lacks snippets and category labels; the API fills those later.

import { platform } from "@otter/runtime/platform";
import {
  connectImap,
  decodeMailboxName,
  type FetchedMessage,
  type SpecialUse,
} from "../../protocols/index.ts";
import { getAccount } from "@otter/runtime/connections/account-store";
import * as store from "../../storage/mail-store.ts";
import type { MessageSummary } from "@otter/contracts/mail-model";
import type { SyncContext } from "../provider.ts";
import { mapMessageSummary } from "./decode.ts";

const ROWS_PER_FETCH = 1000;
const HEADERS = ["From", "To", "Cc", "Subject", "Date", "Message-ID", "References"];

const SYSTEM_LABELS = new Map(
  Object.entries({
    "\\Inbox": "INBOX",
    "\\Important": "IMPORTANT",
    "\\Sent": "SENT",
    "\\Draft": "DRAFT",
    "\\Drafts": "DRAFT",
    "\\Starred": "STARRED",
  }),
);

const FOLDERS: [SpecialUse, string | null][] = [
  ["\\All", null],
  ["\\Junk", "SPAM"],
  ["\\Trash", "TRASH"],
];

export const fillOverImap = Effect.fnUntraced(function* (
  accountId: string,
  ctx: SyncContext,
): Effect.fn.Return<void, Error> {
  const account = yield* getAccount(accountId);
  yield* evaluate(ctx.assertActive);
  const accessToken = yield* attempt(() => platform().google.getAccessToken(accountId));
  yield* evaluate(ctx.assertActive);
  const connect = connectImap({
    host: "imap.gmail.com",
    port: 993,
    security: "tls",
    auth: {
      user: account?.email ?? accountId,
      accessToken,
    },
  });
  yield* Effect.scoped(
    Effect.acquireUseRelease(
      connect,
      (client) =>
        Effect.gen(function* () {
          yield* evaluate(ctx.assertActive);
          const folders = yield* client.list();
          yield* evaluate(ctx.assertActive);
          const userLabels = new Map(
            (yield* store.getLabels(accountId))
              .filter((l) => l.type === "user")
              .map((l) => [l.name, l.id]),
          );
          let synced = 0;
          let total = 0;
          yield* evaluate(() => ctx.update({ phase: "full", synced, total: null }));
          for (const [use, folderLabel] of FOLDERS) {
            const folder = folders.find((f) => f.specialUse === use);
            if (!folder) {
              if (use === "\\All")
                return yield* Effect.fail(new Error("Gmail shows no All Mail folder over IMAP."));
              continue;
            }
            yield* client.select(folder.path, { readOnly: true });
            yield* evaluate(ctx.assertActive);
            const uids = (yield* client.search("ALL")).sort((a, b) => b - a);
            total += uids.length;
            yield* evaluate(() => ctx.update({ total }));
            for (let i = 0; i < uids.length; i += ROWS_PER_FETCH) {
              const fetched = yield* client.fetch(uids.slice(i, i + ROWS_PER_FETCH), {
                flags: true,
                internalDate: true,
                headers: HEADERS,
                gmail: true,
              });
              yield* undisturbed(
                Effect.gen(function* () {
                  yield* evaluate(ctx.assertActive);
                  const rows = fetched
                    .map((m) => rowOf(m, folderLabel, userLabels))
                    .filter((row): row is MessageSummary => row !== null);
                  const fresh = new Set(
                    yield* store.filterUnknownIds(
                      accountId,
                      rows.map((row) => row.id),
                    ),
                  );
                  yield* store.upsertMessages(
                    accountId,
                    rows.filter((row) => fresh.has(row.id)),
                  );
                  synced += rows.length;
                  yield* evaluate(() => ctx.update({ synced }));
                  yield* evaluate(() => ctx.bumpRevision());
                }),
              );
            }
          }
        }),
      (client) => client.logout().pipe(Effect.catch(() => Effect.sync(() => client.close()))),
    ),
  );
});

function rowOf(
  m: FetchedMessage,
  folderLabel: string | null,
  userLabels: Map<string, string>,
): MessageSummary | null {
  if (m.gmailId === undefined) return null;
  const labelIds = new Set<string>();
  for (const raw of m.gmailLabels ?? []) {
    const id = SYSTEM_LABELS.get(raw) ?? userLabels.get(decodeMailboxName(raw));
    if (id) labelIds.add(id);
  }
  if (!m.flags?.includes("\\Seen")) labelIds.add("UNREAD");
  if (m.flags?.includes("\\Flagged")) labelIds.add("STARRED");
  if (folderLabel) labelIds.add(folderLabel);
  const headers = m.headers ?? {};
  return mapMessageSummary({
    id: m.gmailId.toString(16),
    threadId: (m.gmailThreadId ?? m.gmailId).toString(16),
    labelIds: [...labelIds],
    internalDate: String(m.internalDate?.getTime() ?? 0),
    payload: {
      headers: HEADERS.filter((name) => headers[name.toLowerCase()] !== undefined).map((name) => ({
        name,
        value: headers[name.toLowerCase()]!,
      })),
    },
  });
}
