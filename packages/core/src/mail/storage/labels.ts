import type { MailLabel } from "@otter/contracts/mail-model";
import { getDb } from "./database.ts";
import { applyLabelChange } from "./messages.ts";

export function getUnreadIdsForLabel(accountId: string, labelId: string): string[] {
  const rows = getDb()
    .prepare(`
      SELECT m.id FROM messages m
      JOIN message_labels ml
        ON ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = ?
     WHERE m.accountId = ? AND m.unread = 1
    `)
    .all(labelId, accountId) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

// CROSS JOIN keeps SQLite from walking every message by date to sort a few.
export function getMessageIdsForLabel(accountId: string, labelId: string): string[] {
  const d = getDb();
  const rows = d
    .prepare(`
      SELECT m.id FROM message_labels ml
      CROSS JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
     WHERE ml.accountId = ? AND ml.labelId = ?
     ORDER BY m.date DESC
    `)
    .all(accountId, labelId) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

export function countInboxUnreadAll(except: ReadonlySet<string> = new Set()): number {
  const d = getDb();
  const rows = d
    .prepare(`
      SELECT m.accountId, COUNT(DISTINCT COALESCE(m.messageIdHeader, m.id)) AS n
        FROM messages m
       WHERE m.unread = 1
         AND EXISTS (SELECT 1 FROM message_labels l
                      WHERE l.accountId = m.accountId AND l.messageId = m.id AND l.labelId = 'INBOX')
       GROUP BY m.accountId
    `)
    .all() as unknown as { accountId: string; n: number }[];
  return rows.reduce((sum, r) => (except.has(r.accountId) ? sum : sum + r.n), 0);
}

export function countMessagesForLabel(accountId: string, labelId: string): number {
  const d = getDb();
  const row = d
    .prepare("SELECT COUNT(*) AS n FROM message_labels WHERE accountId = ? AND labelId = ?")
    .get(accountId, labelId) as unknown as { n: number };
  return row?.n ?? 0;
}

export function countUnreadForLabel(accountId: string, labelId: string): number {
  const row = getDb()
    .prepare(`
      SELECT COUNT(*) AS n
        FROM messages m
       WHERE m.accountId = ? AND m.unread = 1
         AND EXISTS (SELECT 1 FROM message_labels l
                      WHERE l.accountId = m.accountId AND l.messageId = m.id AND l.labelId = ?)
    `)
    .get(accountId, labelId) as unknown as { n: number };
  return row?.n ?? 0;
}

export function getLabelUnread(accountId: string, labelId: string): number {
  const d = getDb();
  const row = d
    .prepare("SELECT unread FROM labels WHERE accountId = ? AND id = ?")
    .get(accountId, labelId) as unknown as { unread: number | null } | undefined;
  return row?.unread ?? 0;
}

export function upsertLabels(accountId: string, labels: MailLabel[]): void {
  const d = getDb();
  d.exec("BEGIN");
  try {
    d.prepare("DELETE FROM labels WHERE accountId = ?").run(accountId);
    const ins = d.prepare(`
      INSERT INTO labels (accountId, id, name, type, unread, total, bgColor, textColor)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const l of labels) {
      ins.run(
        accountId,
        l.id,
        l.name,
        l.type,
        l.unread ?? null,
        l.total ?? null,
        l.color?.backgroundColor ?? null,
        l.color?.textColor ?? null,
      );
    }
    d.exec("COMMIT");
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }
}

interface LabelRow {
  id: string;
  name: string;
  type: string;
  unread: number | null;
  total: number | null;
  bgColor: string | null;
  textColor: string | null;
}

export function getLabels(accountId: string): MailLabel[] {
  const d = getDb();
  const rows = d
    .prepare("SELECT * FROM labels WHERE accountId = ?")
    .all(accountId) as unknown as LabelRow[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    type: r.type === "system" ? "system" : "user",
    unread: r.unread ?? undefined,
    total: r.total ?? undefined,
    color:
      r.bgColor && r.textColor ? { backgroundColor: r.bgColor, textColor: r.textColor } : undefined,
  }));
}

export function putLabel(accountId: string, label: MailLabel): void {
  getDb()
    .prepare(`
      INSERT INTO labels (accountId, id, name, type, unread, total, bgColor, textColor)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(accountId, id) DO UPDATE SET
        name = excluded.name,
        type = excluded.type,
        bgColor = excluded.bgColor,
        textColor = excluded.textColor
    `)
    .run(
      accountId,
      label.id,
      label.name,
      label.type,
      label.unread ?? null,
      label.total ?? null,
      label.color?.backgroundColor ?? null,
      label.color?.textColor ?? null,
    );
}

export function editLabelLocally(
  accountId: string,
  labelId: string,
  edit: { name?: string; color?: { backgroundColor: string; textColor: string } },
): () => void {
  const before = getLabels(accountId);
  const target = before.find((l) => l.id === labelId);
  if (!target) return () => {};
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
  for (const l of changed) putLabel(accountId, l);
  const previous = before.filter((l) => changed.some((c) => c.id === l.id));
  return () => {
    for (const l of previous) putLabel(accountId, l);
  };
}

export function removeLabelLocally(accountId: string, labelId: string): () => void {
  const label = getLabels(accountId).find((l) => l.id === labelId);
  const messageIds = getMessageIdsForLabel(accountId, labelId);
  for (const id of messageIds) applyLabelChange(accountId, id, [], [labelId]);
  getDb().prepare("DELETE FROM labels WHERE accountId = ? AND id = ?").run(accountId, labelId);
  return () => {
    if (label) putLabel(accountId, label);
    for (const id of messageIds) applyLabelChange(accountId, id, [labelId], []);
  };
}
