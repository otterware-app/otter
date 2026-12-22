import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import type { MailLabel } from "@otter/contracts/mail-model";
import { getDb, atomic } from "./database.ts";
import { applyLabelChange } from "./messages.ts";
import { readIds, readCount } from "./rows.ts";

const readAccountCounts = S.decodeUnknownEffect(
  S.Array(S.Struct({ accountId: S.String, n: S.Number })),
);
const readUnread = S.decodeUnknownEffect(S.Array(S.Struct({ unread: S.NullOr(S.Number) })));

export const getUnreadIdsForLabel = Effect.fnUntraced(function* (
  accountId: string,
  labelId: string,
) {
  const sql = yield* getDb;
  const rows = yield* readIds(
    yield* sql`
      SELECT m.id FROM messages m
      JOIN message_labels ml
        ON ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = ${labelId}
     WHERE m.accountId = ${accountId} AND m.unread = 1
    `,
  );
  return rows.map((r) => r.id);
});

// CROSS JOIN keeps SQLite from walking every message by date to sort a few.
export const getMessageIdsForLabel = Effect.fnUntraced(function* (
  accountId: string,
  labelId: string,
) {
  const sql = yield* getDb;

  const rows = yield* readIds(
    yield* sql`
      SELECT m.id FROM message_labels ml
      CROSS JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
     WHERE ml.accountId = ${accountId} AND ml.labelId = ${labelId}
     ORDER BY m.date DESC
    `,
  );
  return rows.map((r) => r.id);
});

export const countInboxUnreadAll = Effect.fnUntraced(function* (
  except: ReadonlySet<string> = new Set(),
) {
  const sql = yield* getDb;

  const rows = yield* readAccountCounts(
    yield* sql`
      SELECT m.accountId, COUNT(DISTINCT COALESCE(m.messageIdHeader, m.id)) AS n
        FROM messages m
       WHERE m.unread = 1
         AND EXISTS (SELECT 1 FROM message_labels l
                      WHERE l.accountId = m.accountId AND l.messageId = m.id AND l.labelId = 'INBOX')
       GROUP BY m.accountId
    `,
  );
  return rows.reduce((sum, r) => (except.has(r.accountId) ? sum : sum + r.n), 0);
});

export const countMessagesForLabel = Effect.fnUntraced(function* (
  accountId: string,
  labelId: string,
) {
  const sql = yield* getDb;

  const [row] = yield* readCount(
    yield* sql`SELECT COUNT(*) AS n FROM message_labels WHERE accountId = ${accountId} AND labelId = ${labelId}`,
  );
  return row?.n ?? 0;
});

export const countUnreadForLabel = Effect.fnUntraced(function* (
  accountId: string,
  labelId: string,
) {
  const sql = yield* getDb;
  const [row] = yield* readCount(
    yield* sql`
      SELECT COUNT(*) AS n
        FROM messages m
       WHERE m.accountId = ${accountId} AND m.unread = 1
         AND EXISTS (SELECT 1 FROM message_labels l
                      WHERE l.accountId = m.accountId AND l.messageId = m.id AND l.labelId = ${labelId})
    `,
  );
  return row?.n ?? 0;
});

export const getLabelUnread = Effect.fnUntraced(function* (accountId: string, labelId: string) {
  const sql = yield* getDb;

  const [row] = yield* readUnread(
    yield* sql`SELECT unread FROM labels WHERE accountId = ${accountId} AND id = ${labelId}`,
  );
  return row?.unread ?? 0;
});

export const upsertLabels = Effect.fnUntraced(function* (accountId: string, labels: MailLabel[]) {
  const sql = yield* getDb;

  yield* sql`DELETE FROM labels WHERE accountId = ${accountId}`;

  for (const l of labels) {
    yield* sql`
      INSERT INTO labels (accountId, id, name, type, unread, total, bgColor, textColor)
      VALUES (${accountId}, ${l.id}, ${l.name}, ${l.type}, ${l.unread ?? null}, ${l.total ?? null}, ${l.color?.backgroundColor ?? null}, ${l.color?.textColor ?? null})
    `;
  }
}, atomic);

const readLabels = S.decodeUnknownEffect(
  S.Array(
    S.Struct({
      id: S.String,
      name: S.String,
      type: S.String,
      unread: S.NullOr(S.Number),
      total: S.NullOr(S.Number),
      bgColor: S.NullOr(S.String),
      textColor: S.NullOr(S.String),
    }),
  ),
);

export const getLabels = Effect.fnUntraced(function* (accountId: string) {
  const sql = yield* getDb;

  const rows = yield* readLabels(yield* sql`SELECT * FROM labels WHERE accountId = ${accountId}`);
  return rows.map((r): MailLabel => ({
    id: r.id,
    name: r.name,
    type: r.type === "system" ? ("system" as const) : ("user" as const),
    unread: r.unread ?? undefined,
    total: r.total ?? undefined,
    color:
      r.bgColor && r.textColor ? { backgroundColor: r.bgColor, textColor: r.textColor } : undefined,
  }));
});

export const putLabel = Effect.fnUntraced(function* (accountId: string, label: MailLabel) {
  const sql = yield* getDb;
  yield* sql`
      INSERT INTO labels (accountId, id, name, type, unread, total, bgColor, textColor)
      VALUES (${accountId}, ${label.id}, ${label.name}, ${label.type}, ${label.unread ?? null}, ${label.total ?? null}, ${label.color?.backgroundColor ?? null}, ${label.color?.textColor ?? null})
      ON CONFLICT(accountId, id) DO UPDATE SET
        name = excluded.name,
        type = excluded.type,
        bgColor = excluded.bgColor,
        textColor = excluded.textColor
    `;
});

export const editLabelLocally = Effect.fnUntraced(function* (
  accountId: string,
  labelId: string,
  edit: { name?: string; color?: { backgroundColor: string; textColor: string } },
) {
  const before = yield* getLabels(accountId);
  const target = before.find((l) => l.id === labelId);
  if (!target) return Effect.void;
  const changed: MailLabel[] = [];
  if (edit.name && edit.name !== target.name) {
    const prefix = `${target.name}/`;
    for (const l of before) {
      if (l.id === labelId) changed.push({ ...l, name: edit.name });
      else if (l.name.startsWith(prefix))
        changed.push({ ...l, name: `${edit.name}/${l.name.slice(prefix.length)}` });
    }
  }
  if (edit.color) {
    const own = changed.find((l) => l.id === labelId);
    if (own) own.color = edit.color;
    else changed.push({ ...target, color: edit.color });
  }
  for (const l of changed) yield* putLabel(accountId, l);
  const previous = before.filter((l) => changed.some((c) => c.id === l.id));
  return atomic(
    Effect.gen(function* () {
      for (const l of previous) yield* putLabel(accountId, l);
    }),
  );
}, atomic);

export const removeLabelLocally = Effect.fnUntraced(function* (accountId: string, labelId: string) {
  const sql = yield* getDb;
  const label = (yield* getLabels(accountId)).find((l) => l.id === labelId);
  const messageIds = yield* getMessageIdsForLabel(accountId, labelId);
  for (const id of messageIds) yield* applyLabelChange(accountId, id, [], [labelId]);
  yield* sql`DELETE FROM labels WHERE accountId = ${accountId} AND id = ${labelId}`;
  return atomic(
    Effect.gen(function* () {
      if (label) yield* putLabel(accountId, label);
      for (const id of messageIds) yield* applyLabelChange(accountId, id, [labelId], []);
    }),
  );
}, atomic);
