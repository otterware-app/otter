import { ARCHIVE_LABEL_ID } from "@otter/contracts";

import { platform, type SqlDatabase, type SqlStatement } from "../platform.ts";
import { ALL_MAIL_LABEL_ID } from "../types.ts";
import { withPendingLabelIds, withPendingLabels } from "./pending-label-writes.ts";
import type {
  MailLabel,
  MessageSummary,
  MessageDetail,
  CombinedRule,
  ContactSuggestion,
} from "../types.ts";

const MAIL_SCHEMA_VERSION = 2;
const MAX_TRACKED_DELETIONS = 1_000;

let db: SqlDatabase | null = null;
const stmtCache = new WeakMap<SqlDatabase, Map<string, SqlStatement>>();
const recentlyDeleted = new Map<string, Set<string>>();

function recordDeleted(accountId: string, ids: readonly string[]): void {
  if (ids.length === 0) return;
  let set = recentlyDeleted.get(accountId);
  if (!set) recentlyDeleted.set(accountId, (set = new Set()));
  const added: string[] = [];
  for (const id of ids) {
    if (!set.has(id)) added.push(id);
    set.delete(id);
    set.add(id);
  }
  while (set.size > MAX_TRACKED_DELETIONS) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
  if (added.length > 0) {
    platform().broadcast?.("gmail:messages-deleted", { accountId, messageIds: added });
  }
}

function unmarkDeleted(accountId: string, ids: readonly string[]): void {
  const set = recentlyDeleted.get(accountId);
  if (!set) return;
  for (const id of ids) set.delete(id);
  if (set.size === 0) recentlyDeleted.delete(accountId);
}

export function wasMessageDeleted(accountId: string, messageId: string): boolean {
  return recentlyDeleted.get(accountId)?.has(messageId) ?? false;
}

function stmt(d: SqlDatabase, sql: string): SqlStatement {
  let map = stmtCache.get(d);
  if (!map) {
    map = new Map();
    stmtCache.set(d, map);
  }
  let s = map.get(sql);
  if (!s) {
    s = d.prepare(sql);
    map.set(sql, s);
  }
  return s;
}

const SUMMARY_COLUMNS =
  "m.accountId, m.id, m.threadId, m.fromName, m.fromEmail, m.toField, m.cc, m.subject, m.snippet, m.date, m.unread, m.starred, m.hasAttachments, m.labelIds";

function getDb(): SqlDatabase {
  const handle = platform().database();
  if (db === handle) return db;

  const versionRow = handle.prepare("PRAGMA user_version").get() as
    | { user_version?: number }
    | undefined;
  if (versionRow?.user_version === MAIL_SCHEMA_VERSION) {
    db = handle;
    return handle;
  }

  handle.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      accountId      TEXT NOT NULL,
      id             TEXT NOT NULL,
      threadId       TEXT NOT NULL DEFAULT '',
      fromName       TEXT NOT NULL DEFAULT '',
      fromEmail      TEXT NOT NULL DEFAULT '',
      toField        TEXT NOT NULL DEFAULT '',
      subject        TEXT NOT NULL DEFAULT '',
      snippet        TEXT NOT NULL DEFAULT '',
      date           INTEGER NOT NULL DEFAULT 0,
      unread         INTEGER NOT NULL DEFAULT 0,
      starred        INTEGER NOT NULL DEFAULT 0,
      hasAttachments INTEGER NOT NULL DEFAULT 0,
      labelIds       TEXT NOT NULL DEFAULT '[]',
      cc             TEXT,
      bodyHtml       TEXT,
      bodyText       TEXT,
      attachments    TEXT,
      detailFetched  INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (accountId, id)
    );
    CREATE INDEX IF NOT EXISTS idx_messages_account_date ON messages (accountId, date DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_account_thread ON messages (accountId, threadId, date);

    CREATE TABLE IF NOT EXISTS message_labels (
      accountId TEXT NOT NULL,
      messageId TEXT NOT NULL,
      labelId   TEXT NOT NULL,
      PRIMARY KEY (accountId, messageId, labelId)
    );
    CREATE INDEX IF NOT EXISTS idx_mlabels_lookup ON message_labels (accountId, labelId, messageId);

    CREATE TABLE IF NOT EXISTS labels (
      accountId TEXT NOT NULL,
      id        TEXT NOT NULL,
      name      TEXT NOT NULL,
      type      TEXT NOT NULL,
      unread    INTEGER,
      total     INTEGER,
      bgColor   TEXT,
      textColor TEXT,
      PRIMARY KEY (accountId, id)
    );

    CREATE TABLE IF NOT EXISTS sync_state (
      accountId    TEXT PRIMARY KEY,
      historyId    TEXT,
      fullSyncDone INTEGER NOT NULL DEFAULT 0,
      lastSyncAt   INTEGER
    );

    CREATE TABLE IF NOT EXISTS kv (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  // Legacy rows synced before threading behave as single-message threads.
  handle.exec("UPDATE messages SET threadId = id WHERE threadId = '';");

  const messageCols = new Set(
    (
      handle.prepare("SELECT name FROM pragma_table_info('messages')").all() as unknown as {
        name: string;
      }[]
    ).map((c) => c.name),
  );
  if (!messageCols.has("messageIdHeader")) {
    handle.exec("ALTER TABLE messages ADD COLUMN messageIdHeader TEXT;");
  }
  if (!messageCols.has("referencesHeader")) {
    handle.exec("ALTER TABLE messages ADD COLUMN referencesHeader TEXT;");
  }
  if (!messageCols.has("draftId")) {
    handle.exec("ALTER TABLE messages ADD COLUMN draftId TEXT;");
  }
  // Offline body downloads that failed: retried with backoff instead of on
  // every sync (a message Gmail can't serve would otherwise block the queue).
  if (!messageCols.has("bodyAttempts")) {
    handle.exec("ALTER TABLE messages ADD COLUMN bodyAttempts INTEGER NOT NULL DEFAULT 0;");
  }
  if (!messageCols.has("bodyRetryAt")) {
    handle.exec("ALTER TABLE messages ADD COLUMN bodyRetryAt INTEGER NOT NULL DEFAULT 0;");
  }
  if (!messageCols.has("bcc")) {
    handle.exec("ALTER TABLE messages ADD COLUMN bcc TEXT;");
    // Re-read legacy drafts before editing: their cached bodies omitted Bcc.
    handle.exec(`UPDATE messages SET detailFetched = 0 WHERE EXISTS
      (SELECT 1 FROM message_labels l WHERE l.accountId = messages.accountId AND l.messageId = messages.id AND l.labelId = 'DRAFT')`);
  }
  if (!messageCols.has("draftRevision")) {
    handle.exec("ALTER TABLE messages ADD COLUMN draftRevision TEXT;");
    handle.exec(`UPDATE messages SET detailFetched = 0
      WHERE EXISTS (SELECT 1 FROM message_labels l WHERE l.accountId = messages.accountId AND l.messageId = messages.id AND l.labelId = 'DRAFT')
        AND EXISTS (SELECT 1 FROM kv WHERE key = 'outlookPeeked:' || messages.accountId)`);
  }
  // Address sets (addressSet), for alias mailboxes' mail.
  if (!messageCols.has("deliveredTo")) {
    handle.exec("ALTER TABLE messages ADD COLUMN deliveredTo TEXT;");
  }
  if (!messageCols.has("recipients")) {
    handle.exec("ALTER TABLE messages ADD COLUMN recipients TEXT;");
  }
  if (!messageCols.has("replyTo")) {
    handle.exec("ALTER TABLE messages ADD COLUMN replyTo TEXT;");
    // Cached details never kept Reply-To: read them again, so replies go where senders asked.
    handle.exec("UPDATE messages SET detailFetched = 0;");
  }
  // Outlook drafts edited elsewhere kept the body first cached (empty, often): read them again.
  if (!handle.prepare("SELECT 1 FROM kv WHERE key = 'outlookDraftBodiesReread'").get()) {
    handle.exec(`UPDATE messages SET detailFetched = 0 WHERE draftRevision IS NOT NULL;
      INSERT INTO kv (key, value) VALUES ('outlookDraftBodiesReread', '1');`);
  }
  handle.exec(
    "CREATE INDEX IF NOT EXISTS idx_messages_undownloaded ON messages (accountId, detailFetched, date DESC);",
  );

  handle.exec(`
    CREATE INDEX IF NOT EXISTS idx_messages_unread
      ON messages (accountId, COALESCE(messageIdHeader, id), id) WHERE unread = 1;
  `);
  // Each thread's place in every list it's in (`getThreadsPage`), recomputed for threads whose
  // messages or labels changed (`stale_threads`, `refreshThreads`).
  const threadLabelsExist =
    handle
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'thread_labels'")
      .get() !== undefined;
  handle.exec(`
    CREATE TABLE IF NOT EXISTS thread_labels (
      accountId TEXT NOT NULL,
      threadId  TEXT NOT NULL,
      labelId   TEXT NOT NULL,
      sortDate  INTEGER NOT NULL,
      PRIMARY KEY (accountId, threadId, labelId)
    );
    CREATE INDEX IF NOT EXISTS idx_thread_labels_page ON thread_labels (accountId, labelId, sortDate, threadId);
    CREATE TABLE IF NOT EXISTS stale_threads (accountId TEXT NOT NULL, threadId TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS threads_stale_mi AFTER INSERT ON messages BEGIN
      INSERT INTO stale_threads VALUES (new.accountId, new.threadId);
    END;
    CREATE TRIGGER IF NOT EXISTS threads_stale_md AFTER DELETE ON messages BEGIN
      INSERT INTO stale_threads VALUES (old.accountId, old.threadId);
    END;
    CREATE TRIGGER IF NOT EXISTS threads_stale_mu AFTER UPDATE OF accountId, threadId, date ON messages
      WHEN old.accountId IS NOT new.accountId OR old.threadId IS NOT new.threadId OR old.date IS NOT new.date
    BEGIN
      INSERT INTO stale_threads VALUES (old.accountId, old.threadId), (new.accountId, new.threadId);
    END;
    CREATE TRIGGER IF NOT EXISTS threads_stale_li AFTER INSERT ON message_labels BEGIN
      INSERT INTO stale_threads
        SELECT accountId, threadId FROM messages WHERE accountId = new.accountId AND id = new.messageId;
    END;
    CREATE TRIGGER IF NOT EXISTS threads_stale_ld AFTER DELETE ON message_labels BEGIN
      INSERT INTO stale_threads
        SELECT accountId, threadId FROM messages WHERE accountId = old.accountId AND id = old.messageId;
    END;
    CREATE TRIGGER IF NOT EXISTS threads_stale_lu AFTER UPDATE ON message_labels BEGIN
      INSERT INTO stale_threads
        SELECT accountId, threadId FROM messages
         WHERE accountId IN (old.accountId, new.accountId) AND id IN (old.messageId, new.messageId);
    END;
  `);
  if (!threadLabelsExist) {
    handle.exec("INSERT INTO stale_threads SELECT DISTINCT accountId, threadId FROM messages;");
  }

  const ftsCols = handle.prepare("PRAGMA table_info(messages_fts)").all() as unknown as {
    name: string;
  }[];
  const ftsReady = ftsCols.some((c) => c.name === "toField");
  if (!ftsReady) {
    handle.exec(`
      DROP TRIGGER IF EXISTS messages_fts_ai;
      DROP TRIGGER IF EXISTS messages_fts_ad;
      DROP TRIGGER IF EXISTS messages_fts_au;
      DROP TABLE IF EXISTS messages_fts;
      CREATE VIRTUAL TABLE messages_fts USING fts5(
        subject, fromName, fromEmail, toField, cc, snippet, bodyText,
        content='messages', content_rowid='rowid'
      );
    `);
  }
  handle.exec(`
    CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid, subject, fromName, fromEmail, toField, cc, snippet, bodyText)
      VALUES (new.rowid, new.subject, new.fromName, new.fromEmail, new.toField, new.cc, new.snippet, new.bodyText);
    END;
    CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, subject, fromName, fromEmail, toField, cc, snippet, bodyText)
      VALUES ('delete', old.rowid, old.subject, old.fromName, old.fromEmail, old.toField, old.cc, old.snippet, old.bodyText);
    END;
    -- Only when the indexed text changed: sync rewrites the same headers all
    -- the time, and re-indexing means re-tokenizing the whole body.
    DROP TRIGGER IF EXISTS messages_fts_au;
    CREATE TRIGGER messages_fts_au
      AFTER UPDATE OF subject, fromName, fromEmail, toField, cc, snippet, bodyText ON messages
      WHEN old.subject IS NOT new.subject OR old.fromName IS NOT new.fromName
        OR old.fromEmail IS NOT new.fromEmail OR old.toField IS NOT new.toField
        OR old.cc IS NOT new.cc OR old.snippet IS NOT new.snippet
        OR old.bodyText IS NOT new.bodyText
    BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, subject, fromName, fromEmail, toField, cc, snippet, bodyText)
      VALUES ('delete', old.rowid, old.subject, old.fromName, old.fromEmail, old.toField, old.cc, old.snippet, old.bodyText);
      INSERT INTO messages_fts(rowid, subject, fromName, fromEmail, toField, cc, snippet, bodyText)
      VALUES (new.rowid, new.subject, new.fromName, new.fromEmail, new.toField, new.cc, new.snippet, new.bodyText);
    END;
  `);
  if (!ftsReady) {
    handle.exec("INSERT INTO messages_fts(messages_fts) VALUES('rebuild');");
  }

  handle.exec(`PRAGMA user_version = ${MAIL_SCHEMA_VERSION};`);
  db = handle;
  return handle;
}

interface MessageRow {
  accountId: string;
  id: string;
  threadId: string;
  fromName: string;
  fromEmail: string;
  toField: string;
  subject: string;
  snippet: string;
  date: number;
  unread: number;
  starred: number;
  hasAttachments: number;
  labelIds: string;
  cc: string | null;
  bcc: string | null;
  replyTo: string | null;
  bodyHtml: string | null;
  bodyText: string | null;
  attachments: string | null;
  detailFetched: number;
  draftRevision: string | null;
  messageIdHeader: string | null;
  referencesHeader: string | null;
  deliveredTo: string | null;
}

function parseLabelIds(json: string): string[] {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

function rowToSummary(row: MessageRow): MessageSummary {
  return {
    id: row.id,
    accountId: row.accountId,
    threadId: row.threadId,
    fromName: row.fromName,
    fromEmail: row.fromEmail,
    to: row.toField,
    cc: row.cc ?? undefined,
    subject: row.subject,
    snippet: row.snippet,
    date: row.date,
    unread: row.unread === 1,
    starred: row.starred === 1,
    labelIds: parseLabelIds(row.labelIds),
    hasAttachments: row.hasAttachments === 1,
  };
}

interface ThreadRow extends MessageRow {
  sortDate: number;
  threadCount: number;
  threadUnread: number;
  threadStarred: number;
  threadLabels: string | null;
  threadSenders: string;
  threadSubject: string | null;
}

function rowToThreadSummary(row: ThreadRow): MessageSummary {
  return {
    ...rowToSummary(row),
    // What the conversation started as, not its latest message ("RE: …", "Accepted: …").
    subject: row.threadSubject || row.subject,
    date: row.sortDate,
    threadCount: row.threadCount,
    threadUnread: row.threadUnread === 1,
    threadStarred: row.threadStarred === 1,
    threadLabelIds: row.threadLabels ? row.threadLabels.split(",") : [],
    threadSenders: JSON.parse(row.threadSenders) as { name: string; email: string }[],
  };
}

function rowToDetail(row: MessageRow): MessageDetail {
  let attachments: MessageDetail["attachments"] = [];
  if (row.attachments) {
    try {
      attachments = JSON.parse(row.attachments) as MessageDetail["attachments"];
    } catch {
      attachments = [];
    }
  }
  return {
    ...rowToSummary(row),
    bcc: row.bcc ?? undefined,
    replyTo: row.replyTo ?? undefined,
    draftRevision: row.draftRevision ?? undefined,
    bodyHtml: row.bodyHtml,
    bodyText: row.bodyText,
    attachments,
  };
}

/**
 * `counted`: the labels' counts move by what the rows change, as for new mail. Without it they're
 * left as they are, as for a backfill, whose mail the server's counts already have.
 */
export function upsertMessages(
  accountId: string,
  fetched: MessageSummary[],
  opts: { counted?: boolean } = {},
): void {
  if (fetched.length === 0) return;
  inTransaction(() => writeSummaries(accountId, fetched, opts.counted));
  unmarkDeleted(
    accountId,
    fetched.map((m) => m.id),
  );
}

function inTransaction(fn: () => void): void {
  const d = getDb();
  d.exec("BEGIN");
  try {
    fn();
    refreshThreads(d);
    d.exec("COMMIT");
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }
}

/** `<a@x.example><b@y.example>`: `instr` with the brackets matches whole addresses only. */
const addressSet = (addresses: string[]): string =>
  addresses.map((address) => `<${address.toLowerCase()}>`).join("");

function recipientsOf(to: string, cc: string | undefined): string {
  return addressSet(addressList(cc ? `${to},${cc}` : to));
}

function writeSummaries(accountId: string, fetched: MessageSummary[], counted = false): void {
  // Gmail may not have caught up with changes made here moments ago; keep them.
  const messages = withPendingLabels(accountId, fetched);
  const d = getDb();
  const counts: LabelCounts = new Map();
  const before = counted ? countedRows(accountId, messages) : null;

  // A downloaded message's attachments are known: a summary doesn't override them.
  // Before that a summary can say it has some (Outlook's, or Gmail's guess from a
  // multipart/mixed message) but never that it has none, which a list can't tell.
  // A summary without Cc (Gmail's lists) keeps the Cc, and the recipients, a detail brought.
  const upsert = d.prepare(`
    INSERT INTO messages
      (accountId, id, threadId, fromName, fromEmail, toField, subject, snippet, date, unread, starred, hasAttachments, labelIds, messageIdHeader, referencesHeader, cc, recipients, deliveredTo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(accountId, id) DO UPDATE SET
      threadId       = excluded.threadId,
      fromName       = excluded.fromName,
      fromEmail      = excluded.fromEmail,
      toField        = excluded.toField,
      subject        = excluded.subject,
      snippet        = excluded.snippet,
      date           = excluded.date,
      unread         = excluded.unread,
      starred        = excluded.starred,
      labelIds       = excluded.labelIds,
      hasAttachments = CASE WHEN messages.detailFetched = 1 THEN messages.hasAttachments
                            ELSE MAX(messages.hasAttachments, excluded.hasAttachments) END,
      messageIdHeader  = COALESCE(excluded.messageIdHeader, messages.messageIdHeader),
      referencesHeader = COALESCE(excluded.referencesHeader, messages.referencesHeader),
      cc               = COALESCE(excluded.cc, messages.cc),
      recipients       = CASE WHEN excluded.cc IS NULL AND messages.recipients IS NOT NULL
                              THEN messages.recipients ELSE excluded.recipients END,
      deliveredTo      = COALESCE(excluded.deliveredTo, messages.deliveredTo)
  `);
  // A draft edited elsewhere keeps its id on Outlook: its cached body is read again.
  const staleBody = d.prepare(`
    UPDATE messages SET detailFetched = 0
     WHERE accountId = ? AND id = ? AND detailFetched = 1 AND draftRevision IS NOT ?
  `);
  const labelsById = new Map<string, string[]>();
  for (const m of messages) {
    if (m.draftRevision) staleBody.run(accountId, m.id, m.draftRevision);
    upsert.run(
      accountId,
      m.id,
      m.threadId || m.id,
      m.fromName,
      m.fromEmail,
      m.to,
      m.subject,
      m.snippet,
      m.date,
      m.unread ? 1 : 0,
      m.starred ? 1 : 0,
      m.hasAttachments ? 1 : 0,
      JSON.stringify(m.labelIds),
      m.messageIdHeader ?? null,
      m.referencesHeader ?? null,
      m.cc ?? null,
      recipientsOf(m.to, m.cc),
      m.deliveredTo?.length ? addressSet(m.deliveredTo) : null,
    );
    labelsById.set(m.id, m.labelIds);
    if (!before) continue;
    const prior = before.get(m.id);
    if (prior) addCounts(counts, prior.labelIds, prior.unread, -1);
    addCounts(counts, m.labelIds, m.unread, 1);
    before.set(m.id, { labelIds: m.labelIds, unread: m.unread });
  }
  const labels = JSON.stringify(Object.fromEntries(labelsById));
  d.prepare(`
    DELETE FROM message_labels
     WHERE accountId = ? AND messageId IN (SELECT key FROM json_each(?))
  `).run(accountId, labels);
  d.prepare(`
    INSERT OR IGNORE INTO message_labels (accountId, messageId, labelId)
    SELECT ?, m.key, l.value FROM json_each(?) m CROSS JOIN json_each(m.value) l
  `).run(accountId, labels);
  moveCounts(accountId, counts);
}

function countedRows(
  accountId: string,
  messages: MessageSummary[],
): Map<string, { labelIds: string[]; unread: boolean }> {
  const rows = new Map<string, { labelIds: string[]; unread: boolean }>();
  for (let i = 0; i < messages.length; i += 500) {
    const chunk = messages.slice(i, i + 500).map((m) => m.id);
    const found = getDb()
      .prepare(
        `SELECT id, labelIds, unread FROM messages WHERE accountId = ? AND id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .all(accountId, ...chunk) as unknown as { id: string; labelIds: string; unread: number }[];
    for (const r of found) {
      rows.set(r.id, { labelIds: parseLabelIds(r.labelIds), unread: r.unread === 1 });
    }
  }
  return rows;
}

export function upsertMessageDetail(
  accountId: string,
  detail: MessageDetail,
  opts: { counted?: boolean } = {},
): void {
  upsertMessageDetails(accountId, [detail], opts);
}

export function upsertMessageDetails(
  accountId: string,
  details: MessageDetail[],
  opts: { counted?: boolean } = {},
): void {
  if (details.length === 0) return;
  const setBody = getDb().prepare(`
    UPDATE messages
       SET cc = ?, recipients = ?, bcc = ?, replyTo = ?, bodyHtml = ?, bodyText = ?, attachments = ?, hasAttachments = ?, draftRevision = ?, detailFetched = 1
     WHERE accountId = ? AND id = ?
  `);
  inTransaction(() => {
    writeSummaries(accountId, details, opts.counted);
    for (const detail of details) {
      setBody.run(
        detail.cc ?? null,
        recipientsOf(detail.to, detail.cc),
        detail.bcc ?? null,
        detail.replyTo ?? null,
        detail.bodyHtml,
        detail.bodyText,
        JSON.stringify(detail.attachments),
        detail.hasAttachments ? 1 : 0,
        detail.draftRevision ?? null,
        accountId,
        detail.id,
      );
    }
  });
  unmarkDeleted(
    accountId,
    details.map((d) => d.id),
  );
}

type LabelCounts = Map<string, { total: number; unread: number }>;

/** What a message adds to its labels' counts, as `countLabel` counts: mail in Spam or Trash only to those. */
function addCounts(
  counts: LabelCounts,
  labelIds: Iterable<string>,
  unread: boolean,
  sign: 1 | -1,
): void {
  const labels = new Set(labelIds);
  const binned = labels.has("SPAM") || labels.has("TRASH");
  for (const id of labels) {
    if (binned && id !== "SPAM" && id !== "TRASH") continue;
    const count = counts.get(id) ?? { total: 0, unread: 0 };
    count.total += sign;
    if (unread) count.unread += sign;
    counts.set(id, count);
  }
}

/**
 * Moves the labels' counts by what a change did, in its transaction: recounting a label whole
 * walks all its mail (tens of milliseconds for a category at 50,000 messages). A label still
 * without counts is counted whole.
 */
function moveCounts(accountId: string, counts: LabelCounts): void {
  const moved = [...counts].filter(([, c]) => c.total !== 0 || c.unread !== 0);
  if (moved.length === 0) return;
  const d = getDb();
  const move = d.prepare(`
    UPDATE labels SET total = MAX(0, total + ?), unread = MAX(0, unread + ?)
     WHERE accountId = ? AND id = ? AND total IS NOT NULL AND unread IS NOT NULL
  `);
  const uncounted: string[] = [];
  for (const [labelId, c] of moved) {
    if (move.run(c.total, c.unread, accountId, labelId).changes === 0) uncounted.push(labelId);
  }
  if (uncounted.length === 0) return;
  const rows = d
    .prepare("SELECT id FROM labels WHERE accountId = ? AND id IN (SELECT value FROM json_each(?))")
    .all(accountId, JSON.stringify(uncounted)) as unknown as { id: string }[];
  recomputeLabelCounts(
    accountId,
    rows.map((r) => r.id),
  );
}

export function recountLabels(accountId: string, labelIds: string[]): void {
  recomputeLabelCounts(accountId, [...new Set(labelIds)]);
}

/**
 * Recomputes and persists `labels.unread`/`total` for the given label ids from
 * the local message cache, as their lists show it (`countLabel`). Changes move
 * the counts instead (`moveCounts`); this is for mail written without them.
 */
function recomputeLabelCounts(accountId: string, labelIds: string[]): void {
  if (labelIds.length === 0) return;
  const d = getDb();
  const placeholders = labelIds.map(() => "?").join(", ");
  const rows = d
    .prepare(`
      SELECT ml.labelId AS labelId, COUNT(*) AS total, SUM(m.unread) AS unread
        FROM message_labels ml
        JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
       WHERE ml.accountId = ? AND ml.labelId IN (${placeholders})
         AND (ml.labelId IN ('SPAM', 'TRASH') OR ${NOT_SPAM_TRASH})
       GROUP BY ml.labelId
    `)
    .all(accountId, ...labelIds) as unknown as {
    labelId: string;
    total: number;
    unread: number | null;
  }[];
  const counts = new Map(rows.map((r) => [r.labelId, { total: r.total, unread: r.unread ?? 0 }]));
  const update = d.prepare(
    "UPDATE labels SET unread = ?, total = ? WHERE accountId = ? AND id = ?",
  );
  for (const labelId of labelIds) {
    const c = counts.get(labelId) ?? { total: 0, unread: 0 };
    update.run(c.unread, c.total, accountId, labelId);
  }
}

/** Draft updates mint a new message id — drop stale local draft rows of the
    same thread so the Drafts view doesn't show duplicates until sync. */
export function deleteOtherDraftsInThread(
  accountId: string,
  threadId: string,
  keepMessageId: string,
): void {
  const d = getDb();
  const rows = d
    .prepare(
      `SELECT m.id FROM messages m
        WHERE m.accountId = ? AND m.threadId = ? AND m.id != ?
          AND EXISTS (SELECT 1 FROM message_labels ml
                       WHERE ml.accountId = m.accountId AND ml.messageId = m.id
                         AND ml.labelId = 'DRAFT')`,
    )
    .all(accountId, threadId, keepMessageId) as unknown as { id: string }[];
  for (const row of rows) deleteMessage(accountId, row.id);
}

function deleteMessageRow(accountId: string, messageId: string): boolean {
  const d = getDb();
  const existing = d
    .prepare("SELECT labelIds, unread FROM messages WHERE accountId = ? AND id = ?")
    .get(accountId, messageId) as unknown as { labelIds: string; unread: number } | undefined;
  if (!existing) return false;
  const counts: LabelCounts = new Map();
  addCounts(counts, parseLabelIds(existing.labelIds), existing.unread === 1, -1);

  inTransaction(() => {
    d.prepare("DELETE FROM messages WHERE accountId = ? AND id = ?").run(accountId, messageId);
    d.prepare("DELETE FROM message_labels WHERE accountId = ? AND messageId = ?").run(
      accountId,
      messageId,
    );
    moveCounts(accountId, counts);
  });
  return true;
}

export function deleteMessage(accountId: string, messageId: string): boolean {
  const deleted = deleteMessageRow(accountId, messageId);
  recordDeleted(accountId, [messageId]);
  return deleted;
}

export function renameMessage(
  accountId: string,
  fromId: string,
  toId: string,
  labelIds: string[],
): void {
  const d = getDb();
  const prior = getMessageLabelIds(accountId, fromId);
  if (!prior) return;
  if (getMessageLabelIds(accountId, toId)) {
    deleteMessageRow(accountId, fromId);
  } else {
    d.exec("BEGIN");
    try {
      d.prepare("UPDATE messages SET id = ? WHERE accountId = ? AND id = ?").run(
        toId,
        accountId,
        fromId,
      );
      d.prepare(
        "UPDATE message_labels SET messageId = ? WHERE accountId = ? AND messageId = ?",
      ).run(toId, accountId, fromId);
      refreshThreads(d);
      d.exec("COMMIT");
    } catch (err) {
      d.exec("ROLLBACK");
      throw err;
    }
  }
  const current = getMessageLabelIds(accountId, toId) ?? [];
  applyLabelChange(
    accountId,
    toId,
    labelIds.filter((l) => !current.includes(l)),
    current.filter((l) => !labelIds.includes(l)),
  );
}

export function getMessageIdsByHeader(accountId: string, messageIdHeader: string): string[] {
  const rows = getDb()
    .prepare("SELECT id FROM messages WHERE accountId = ? AND messageIdHeader = ?")
    .all(accountId, messageIdHeader) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

export function getMessageIdsWithPrefix(accountId: string, prefix: string): string[] {
  const rows = getDb()
    .prepare("SELECT id FROM messages WHERE accountId = ? AND id >= ? AND id < ?")
    .all(accountId, prefix, `${prefix}\uffff`) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

export function getMessageLabelIds(accountId: string, messageId: string): string[] | null {
  const row = getDb()
    .prepare("SELECT labelIds FROM messages WHERE accountId = ? AND id = ?")
    .get(accountId, messageId) as unknown as { labelIds: string } | undefined;
  return row ? parseLabelIds(row.labelIds) : null;
}

export function applyLabelChange(
  accountId: string,
  messageId: string,
  addLabelIds: string[],
  removeLabelIds: string[],
): void {
  const d = getDb();
  const existing = d
    .prepare("SELECT labelIds, unread FROM messages WHERE accountId = ? AND id = ?")
    .get(accountId, messageId) as unknown as { labelIds: string; unread: number } | undefined;
  if (!existing) return;
  const counts: LabelCounts = new Map();
  addCounts(counts, parseLabelIds(existing.labelIds), existing.unread === 1, -1);

  inTransaction(() => {
    for (const lid of removeLabelIds) {
      d.prepare(
        "DELETE FROM message_labels WHERE accountId = ? AND messageId = ? AND labelId = ?",
      ).run(accountId, messageId, lid);
    }
    for (const lid of addLabelIds) {
      d.prepare(
        "INSERT OR IGNORE INTO message_labels (accountId, messageId, labelId) VALUES (?, ?, ?)",
      ).run(accountId, messageId, lid);
    }
    const labelRows = d
      .prepare("SELECT labelId FROM message_labels WHERE accountId = ? AND messageId = ?")
      .all(accountId, messageId) as unknown as { labelId: string }[];
    const newLabelIds = labelRows.map((r) => r.labelId);
    d.prepare(
      "UPDATE messages SET labelIds = ?, unread = ?, starred = ? WHERE accountId = ? AND id = ?",
    ).run(
      JSON.stringify(newLabelIds),
      newLabelIds.includes("UNREAD") ? 1 : 0,
      newLabelIds.includes("STARRED") ? 1 : 0,
      accountId,
      messageId,
    );
    addCounts(counts, newLabelIds, newLabelIds.includes("UNREAD"), 1);
    moveCounts(accountId, counts);
  });
}

const kept = (listed: boolean, alias: string) => (listed ? `AND ${notInBins(alias)}` : "");

/**
 * One row per thread of `pageSql`, a page of (accountId, threadId, sortDate): rollups
 * (count/unread/starred/labels) and the representative row (the thread's latest message)
 * are computed over every locally-cached message of the thread, so e.g. an Inbox thread
 * counts your sent replies like Gmail does; with `listed`, only those outside Trash and
 * Junk, which views other than those leave out (as Gmail's and Outlook's own conversations do).
 */
function threadPageQuery(pageSql: string, listed: boolean): string {
  return `
    WITH page AS (${pageSql}),
    agg AS (
      SELECT page.accountId AS accountId, page.threadId AS threadId, page.sortDate AS sortDate,
             -- Copies of one message (delivered to two of its addresses) count once.
             COUNT(DISTINCT COALESCE(t.messageIdHeader, t.id)) AS threadCount,
             MAX(t.unread) AS threadUnread,
             MAX(t.starred) AS threadStarred,
             MAX(t.date) AS repDate
        FROM page
        JOIN messages t ON t.accountId = page.accountId AND t.threadId = page.threadId
       WHERE 1 ${kept(listed, "t")}
       GROUP BY page.accountId, page.threadId
    )
    SELECT ${SUMMARY_COLUMNS}, agg.sortDate AS sortDate, agg.threadCount AS threadCount,
           agg.threadUnread AS threadUnread,
           agg.threadStarred AS threadStarred,
           -- CROSS JOIN pins the order: the thread's messages first (indexed by
           -- thread), then each one's labels by primary key.
           (SELECT GROUP_CONCAT(DISTINCT tl.labelId)
              FROM messages tm
              CROSS JOIN message_labels tl ON tl.accountId = tm.accountId AND tl.messageId = tm.id
             WHERE tm.accountId = agg.accountId AND tm.threadId = agg.threadId ${kept(listed, "tm")}) AS threadLabels,
           -- Each sender once, by their latest message (its name, as SQLite takes bare columns
           -- from MAX's row); drafts aren't from anyone yet.
           (SELECT json_group_array(json_object('name', p.name, 'email', p.email) ORDER BY p.last)
              FROM (SELECT MAX(ts.date) AS last, ts.fromName AS name, ts.fromEmail AS email
                      FROM messages ts
                     WHERE ts.accountId = agg.accountId AND ts.threadId = agg.threadId ${kept(listed, "ts")}
                       AND NOT EXISTS (SELECT 1 FROM message_labels tsd
                                        WHERE tsd.accountId = ts.accountId AND tsd.messageId = ts.id
                                          AND tsd.labelId = 'DRAFT')
                     GROUP BY lower(ts.fromEmail)) p) AS threadSenders,
           (SELECT tf.subject
              FROM messages tf
             WHERE tf.accountId = agg.accountId AND tf.threadId = agg.threadId ${kept(listed, "tf")}
               AND NOT EXISTS (SELECT 1 FROM message_labels tfd
                                WHERE tfd.accountId = tf.accountId AND tfd.messageId = tf.id
                                  AND tfd.labelId = 'DRAFT')
             ORDER BY tf.date ASC, tf.id ASC LIMIT 1) AS threadSubject
      FROM agg
      JOIN messages m
        ON m.accountId = agg.accountId AND m.threadId = agg.threadId AND m.date = agg.repDate
       ${kept(listed, "m")}
     GROUP BY agg.accountId, agg.threadId
     ORDER BY agg.sortDate DESC, agg.threadId DESC
  `;
}

/**
 * A page of the threads `matchedSql` selects (accountId, threadId pairs), for
 * `threadPageQuery`. Outside the Drafts view a draft doesn't move its thread: the thread
 * sorts and dates by its latest other message, as in Gmail (as `refreshThreads` keeps it).
 */
function matchedPage(matchedSql: string, draftsView: boolean, listed: boolean): string {
  const sortDate = draftsView
    ? "MAX(t.date)"
    : `COALESCE(MAX(CASE WHEN NOT EXISTS (SELECT 1 FROM message_labels td
                     WHERE td.accountId = t.accountId AND td.messageId = t.id AND td.labelId = 'DRAFT')
                   THEN t.date END), MAX(t.date))`;
  return `
    SELECT t.accountId AS accountId, t.threadId AS threadId, ${sortDate} AS sortDate
      FROM messages t
      JOIN (${matchedSql}) mt ON mt.accountId = t.accountId AND mt.threadId = t.threadId
     WHERE 1 ${kept(listed, "t")}
     GROUP BY t.accountId, t.threadId
     ORDER BY sortDate DESC, t.threadId DESC
     LIMIT ? OFFSET ?
  `;
}

const hasStaleThreads = (d: SqlDatabase) =>
  stmt(d, "SELECT 1 FROM stale_threads LIMIT 1").get() !== undefined;

/**
 * Brings `thread_labels` up to date for the threads changed since: a row for each label a
 * thread has a message in (one outside Trash and Junk, but for those two), and one for All
 * Mail, with the date the list sorts it by, as `matchedPage` computes it. Each write's
 * transaction runs it for what it changed, so no read waits on thousands of threads at once
 * (a sync writes in small batches); a read catches up on writes made outside one.
 */
function refreshThreads(d: SqlDatabase): void {
  if (!hasStaleThreads(d)) return;
  d.exec(`
    DELETE FROM thread_labels
     WHERE (accountId, threadId) IN (SELECT accountId, threadId FROM stale_threads);
    WITH t AS (
      SELECT m.accountId AS accountId, m.threadId AS threadId, m.id AS id, m.date AS date,
             EXISTS (SELECT 1 FROM message_labels l
                      WHERE l.accountId = m.accountId AND l.messageId = m.id AND l.labelId = 'DRAFT') AS draft,
             NOT ${notInBins("m")} AS binned
        FROM (SELECT DISTINCT accountId, threadId FROM stale_threads) s
        CROSS JOIN messages m ON m.accountId = s.accountId AND m.threadId = s.threadId
    ),
    dated AS (
      SELECT id, accountId, threadId, binned,
             COALESCE(MAX(CASE WHEN NOT draft AND NOT binned THEN date END) OVER thread,
                      MAX(CASE WHEN NOT binned THEN date END) OVER thread) AS listed,
             MAX(CASE WHEN NOT binned THEN date END) OVER thread AS drafts,
             COALESCE(MAX(CASE WHEN NOT draft THEN date END) OVER thread, MAX(date) OVER thread) AS bins
        FROM t
      WINDOW thread AS (PARTITION BY accountId, threadId)
    )
    INSERT INTO thread_labels (accountId, threadId, labelId, sortDate)
    SELECT DISTINCT d.accountId, d.threadId, ml.labelId,
           CASE WHEN ml.labelId IN ('SPAM', 'TRASH') THEN d.bins
                WHEN ml.labelId = 'DRAFT' THEN d.drafts
                ELSE d.listed END
      FROM dated d
      CROSS JOIN message_labels ml ON ml.accountId = d.accountId AND ml.messageId = d.id
     WHERE (ml.labelId IN ('SPAM', 'TRASH') OR NOT d.binned) AND ml.labelId != '${ALL_MAIL_LABEL_ID}'
    UNION ALL
    SELECT DISTINCT accountId, threadId, '${ALL_MAIL_LABEL_ID}', listed FROM dated WHERE listed IS NOT NULL;
    DELETE FROM stale_threads;
  `);
}

const notInBins = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM message_labels mlx WHERE mlx.accountId = ${alias}.accountId AND mlx.messageId = ${alias}.id AND mlx.labelId IN ('SPAM', 'TRASH'))`;

const NOT_SPAM_TRASH = notInBins("m");

/** Lower-cased; `sendAs` is the parent's whole Send from list. */
export type AliasScope = { address: string; sendAs: string[] };
/** A parent's own mail: without what its alias mailboxes (`aliases`, lower-cased) have. */
export type RestScope = { aliases: string[]; sendAs: string[] };
export type MailboxScope = AliasScope | RestScope;

const inSet = (column: string) => `instr(COALESCE(${column}, ''), '<' || ? || '>') > 0`;
const SENT_BY = "lower(m.fromEmail) = ?";

/**
 * A copy delivered to any of the parent's other addresses (iCloud's Original-Recipient,
 * Postfix's X-Original-To) is for the aliases named there only. Otherwise, delivered to the
 * mailbox's own address or with no delivery headers, To and Cc decide.
 */
function receivedBy({ address, sendAs }: AliasScope): { clause: string; params: string[] } {
  const named = sendAs.length > 0 ? sendAs.map(() => inSet("m.deliveredTo")).join(" OR ") : "0";
  return {
    clause: `(CASE WHEN ${named} THEN ${inSet("m.deliveredTo")} ELSE ${inSet("m.recipients")} END)`,
    params: [...sendAs, address, address],
  };
}

function aliasWhere(
  labelId: string | undefined,
  alias: AliasScope,
): { clause: string; params: string[] } {
  const received = receivedBy(alias);
  if (labelId === "INBOX" || labelId === "SPAM") return received;
  if (labelId === "SENT" || labelId === "DRAFT") {
    return { clause: SENT_BY, params: [alias.address] };
  }
  return {
    clause: `(${received.clause} OR ${SENT_BY})`,
    params: [...received.params, alias.address],
  };
}

function anyAliasWhere(
  labelId: string | undefined,
  { aliases, sendAs }: RestScope,
): { clause: string; params: string[] } {
  const each = aliases.map((address) => aliasWhere(labelId, { address, sendAs }));
  return {
    clause: `(${each.map((e) => e.clause).join(" OR ") || "0"})`,
    params: each.flatMap((e) => e.params),
  };
}

function scopeWhere(
  labelId: string | undefined,
  scope: MailboxScope,
): { clause: string; params: string[] } {
  if ("address" in scope) return aliasWhere(labelId, scope);
  const theirs = anyAliasWhere(labelId, scope);
  return { clause: `NOT ${theirs.clause}`, params: theirs.params };
}

export function getThreadsPage(
  accountId: string,
  labelId: string,
  offset: number,
  limit: number,
  scope?: MailboxScope,
): { messages: MessageSummary[]; hasMore: boolean } {
  const d = getDb();
  if (hasStaleThreads(d)) inTransaction(() => refreshThreads(d));
  const listed = labelId !== "SPAM" && labelId !== "TRASH";
  const own = scope ? scopeWhere(labelId, scope) : null;
  const inLabel =
    labelId === ALL_MAIL_LABEL_ID
      ? ""
      : "AND EXISTS (SELECT 1 FROM message_labels ml WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = tl.labelId)";
  // A scoped list keeps the threads with a message of its own there. LIMIT 1 keeps SQLite
  // (3.53) from making the EXISTS a join, whose OFFSET would count each matching message.
  const ownSql = own
    ? `AND EXISTS (SELECT 1 FROM messages m
                    WHERE m.accountId = tl.accountId AND m.threadId = tl.threadId
                      ${inLabel} ${kept(listed, "m")} AND ${own.clause} LIMIT 1)`
    : "";
  const rows = stmt(
    d,
    threadPageQuery(
      `
        SELECT tl.accountId AS accountId, tl.threadId AS threadId, tl.sortDate AS sortDate
          FROM thread_labels tl
         WHERE tl.accountId = ? AND tl.labelId = ? ${ownSql}
         ORDER BY tl.sortDate DESC, tl.threadId DESC
         LIMIT ? OFFSET ?
      `,
      listed,
    ),
  ).all(accountId, labelId, ...(own?.params ?? []), limit + 1, offset) as unknown as ThreadRow[];

  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).map(rowToThreadSummary), hasMore };
}

const ALIAS_FOLDERS = ["INBOX", "STARRED", "SENT", "DRAFT", ARCHIVE_LABEL_ID, "SPAM", "TRASH"];

function countWhere(
  accountId: string,
  labelId: string,
  own: { clause: string; params: string[] },
): { total: number; unread: number } {
  const exclusion = labelId === "SPAM" || labelId === "TRASH" ? "" : `AND ${NOT_SPAM_TRASH}`;
  return getDb()
    .prepare(`
      SELECT COUNT(*) AS total, COALESCE(SUM(m.unread), 0) AS unread
        FROM message_labels ml
        JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
       WHERE ml.accountId = ? AND ml.labelId = ? ${exclusion} AND ${own.clause}
    `)
    .get(accountId, labelId, ...own.params) as unknown as { total: number; unread: number };
}

/** A label's mail as its list shows it: what's in Spam or Trash only in those. */
export function countLabel(accountId: string, labelId: string): { total: number; unread: number } {
  return countWhere(accountId, labelId, { clause: "1", params: [] });
}

export function getAliasLabels(accountId: string, alias: AliasScope): MailLabel[] {
  const parent = new Set(getLabels(accountId).map((l) => l.id));
  return ALIAS_FOLDERS.filter((id) => parent.has(id)).map((id) => {
    const { total, unread } = countWhere(accountId, id, aliasWhere(id, alias));
    return { id, name: id, type: "system", unread, total };
  });
}

/**
 * The parent's folders, counting without its alias mailboxes' mail. The server counts what
 * isn't cached yet too, so theirs is taken off its counts rather than counted afresh.
 */
export function withoutAliasMail(
  accountId: string,
  labels: MailLabel[],
  rest: RestScope,
): MailLabel[] {
  return labels.map((label) => {
    if (!ALIAS_FOLDERS.includes(label.id)) return label;
    const theirs = countWhere(accountId, label.id, anyAliasWhere(label.id, rest));
    return {
      ...label,
      ...(label.unread !== undefined ? { unread: Math.max(0, label.unread - theirs.unread) } : {}),
      ...(label.total !== undefined ? { total: Math.max(0, label.total - theirs.total) } : {}),
    };
  });
}

/** Of copies with one Message-ID: the alias mailbox's own, then any but a draft, then the first. */
function copyRank(row: MessageRow, alias: string | undefined): number {
  const own =
    !!alias && (row.deliveredTo?.includes(`<${alias}>`) || row.fromEmail.toLowerCase() === alias)
      ? 0
      : 2;
  return own + (parseLabelIds(row.labelIds).includes("DRAFT") ? 1 : 0);
}

/** Each message once, unread while any copy is; actions still take every copy (`getCopies`). */
export function getThreadForReading(
  accountId: string,
  threadId: string,
  alias?: string,
): MessageSummary[] {
  const rows = stmt(
    getDb(),
    `SELECT ${SUMMARY_COLUMNS}, m.deliveredTo, m.messageIdHeader FROM messages m WHERE m.accountId = ? AND m.threadId = ? ORDER BY m.date ASC, m.id ASC`,
  ).all(accountId, threadId) as unknown as MessageRow[];
  const shown = new Map<string, { row: MessageRow; unread: boolean }>();
  for (const row of rows) {
    const key = row.messageIdHeader ?? row.id;
    const kept = shown.get(key);
    const unread = row.unread === 1 || kept?.unread === true;
    if (!kept || copyRank(row, alias) < copyRank(kept.row, alias)) shown.set(key, { row, unread });
    else kept.unread = unread;
  }
  return rows.flatMap((row) => {
    const kept = shown.get(row.messageIdHeader ?? row.id);
    return kept?.row === row ? [{ ...rowToSummary(row), unread: kept.unread }] : [];
  });
}

const folderOf = (labelIds: string): string =>
  parseLabelIds(labelIds)
    .filter((id) => !["UNREAD", "STARRED", "IMPORTANT"].includes(id) && !id.startsWith("category:"))
    .sort()
    .join();

/** With `sameFolder`, a Bcc'd copy beside it moves too, your own copy in Sent doesn't. */
export function getCopies(accountId: string, messageId: string, sameFolder = false): string[] {
  const rows = getDb()
    .prepare(
      `SELECT c.id, c.labelIds, m.labelIds AS own FROM messages m
         JOIN messages c ON c.accountId = m.accountId AND c.threadId = m.threadId
                        AND c.messageIdHeader = m.messageIdHeader
        WHERE m.accountId = ? AND m.id = ? AND c.id != m.id`,
    )
    .all(accountId, messageId) as unknown as { id: string; labelIds: string; own: string }[];
  const copies = rows.filter((r) => !sameFolder || folderOf(r.labelIds) === folderOf(r.own));
  return [messageId, ...copies.map((r) => r.id)];
}

export function setDeliveredTo(
  accountId: string,
  messages: { id: string; deliveredTo: string[] }[],
): void {
  if (messages.length === 0) return;
  const d = getDb();
  const read = d.prepare("SELECT toField, cc FROM messages WHERE accountId = ? AND id = ?");
  const write = d.prepare(
    "UPDATE messages SET deliveredTo = ?, recipients = ? WHERE accountId = ? AND id = ?",
  );
  inTransaction(() => {
    for (const m of messages) {
      const row = read.get(accountId, m.id) as unknown as
        | { toField: string; cc: string | null }
        | undefined;
      if (!row) continue;
      write.run(
        m.deliveredTo.length > 0 ? addressSet(m.deliveredTo) : null,
        recipientsOf(row.toField, row.cc ?? undefined),
        accountId,
        m.id,
      );
    }
  });
}

export function getThreadSummaries(accountId: string, threadIds: string[]): MessageSummary[] {
  if (threadIds.length === 0) return [];
  const rows = getDb()
    .prepare(
      threadPageQuery(
        matchedPage(
          `
          SELECT DISTINCT m.accountId AS accountId, m.threadId AS threadId
            FROM messages m
           WHERE m.accountId = ? AND m.threadId IN (SELECT value FROM json_each(?))
        `,
          false,
          false,
        ),
        false,
      ),
    )
    .all(accountId, JSON.stringify(threadIds), threadIds.length, 0) as unknown as ThreadRow[];
  const byThread = new Map(rows.map((r) => [r.threadId, rowToThreadSummary(r)]));
  return threadIds.flatMap((id) => {
    const row = byThread.get(id);
    return row ? [row] : [];
  });
}

export function getThreadMessages(accountId: string, threadId: string): MessageSummary[] {
  const d = getDb();
  const rows = stmt(
    d,
    `SELECT ${SUMMARY_COLUMNS} FROM messages m WHERE m.accountId = ? AND m.threadId = ? ORDER BY m.date ASC, m.id ASC`,
  ).all(accountId, threadId) as unknown as MessageRow[];
  return rows.map(rowToSummary);
}

function getThreadMessageIds(accountId: string, threadId: string): string[] {
  const d = getDb();
  const rows = d
    .prepare("SELECT id FROM messages WHERE accountId = ? AND threadId = ?")
    .all(accountId, threadId) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

export function deleteThread(accountId: string, threadId: string): void {
  for (const id of getThreadMessageIds(accountId, threadId)) {
    deleteMessage(accountId, id);
  }
}

export function getMessageDetail(accountId: string, messageId: string): MessageDetail | null {
  const d = getDb();
  const row = stmt(d, "SELECT * FROM messages WHERE accountId = ? AND id = ?").get(
    accountId,
    messageId,
  ) as unknown as MessageRow | undefined;
  if (!row || row.detailFetched !== 1) return null;
  return rowToDetail(row);
}

export function getStoredDraftRevision(accountId: string, id: string): string | null {
  const row = getDb()
    .prepare(
      "SELECT draftRevision FROM messages WHERE accountId = ? AND id = ? AND detailFetched = 1",
    )
    .get(accountId, id) as unknown as { draftRevision: string | null } | undefined;
  return row?.draftRevision ?? null;
}

/** A saved draft's attachment IDs need a fresh detail before it is reopened. */
export function invalidateMessageDetail(accountId: string, id: string): void {
  getDb()
    .prepare("UPDATE messages SET detailFetched = 0 WHERE accountId = ? AND id = ?")
    .run(accountId, id);
}

export function getStoredReplyHeaders(
  accountId: string,
  messageId: string,
): { messageIdHeader: string | null; referencesHeader: string | null } {
  const d = getDb();
  const row = d
    .prepare(
      "SELECT messageIdHeader, referencesHeader FROM messages WHERE accountId = ? AND id = ?",
    )
    .get(accountId, messageId) as unknown as
    | { messageIdHeader: string | null; referencesHeader: string | null }
    | undefined;
  return {
    messageIdHeader: row?.messageIdHeader ?? null,
    referencesHeader: row?.referencesHeader ?? null,
  };
}

export function setReplyHeaders(
  accountId: string,
  messageId: string,
  messageIdHeader: string | null,
  referencesHeader: string | null,
): void {
  getDb()
    .prepare(
      "UPDATE messages SET messageIdHeader = ?, referencesHeader = ? WHERE accountId = ? AND id = ?",
    )
    .run(messageIdHeader, referencesHeader, accountId, messageId);
}

export function getUndownloadedMessages(
  accountId: string,
  limit: number,
): { id: string; threadId: string }[] {
  return getDb()
    .prepare(
      `SELECT m.id, m.threadId FROM messages m
        WHERE m.accountId = ? AND m.detailFetched = 0 AND m.bodyRetryAt <= ?
        ORDER BY EXISTS (
          SELECT 1 FROM message_labels ml
           WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = 'INBOX'
        ) DESC, m.date DESC
        LIMIT ?`,
    )
    .all(accountId, Date.now(), limit) as unknown as { id: string; threadId: string }[];
}

export function countUndownloaded(accountId: string): number {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM messages WHERE accountId = ? AND detailFetched = 0 AND bodyRetryAt <= ?",
    )
    .get(accountId, Date.now()) as unknown as { n: number };
  return row?.n ?? 0;
}

const BODY_RETRY_BASE_MS = 10 * 60_000;
const BODY_RETRY_MAX_MS = 24 * 60 * 60_000;

export function markBodyFetchFailed(accountId: string, messageId: string): void {
  const row = getDb()
    .prepare("SELECT bodyAttempts FROM messages WHERE accountId = ? AND id = ?")
    .get(accountId, messageId) as unknown as { bodyAttempts: number } | undefined;
  if (!row) return;
  const delay = Math.min(BODY_RETRY_BASE_MS * 2 ** row.bodyAttempts, BODY_RETRY_MAX_MS);
  getDb()
    .prepare(
      "UPDATE messages SET bodyAttempts = bodyAttempts + 1, bodyRetryAt = ? WHERE accountId = ? AND id = ?",
    )
    .run(Date.now() + delay, accountId, messageId);
}

export type HistoryOp =
  | { kind: "labelsAdded" | "labelsRemoved"; id: string; labelIds: string[] }
  | { kind: "deleted"; id: string };

/**
 * Applies one history-feed delta in a single transaction, the labels' counts moving with it.
 * Returns the ids that had label changes but aren't cached, so sync can fetch mail it missed.
 */
export function applyHistoryChanges(
  accountId: string,
  ops: HistoryOp[],
  { counted = true, keepPending = false } = {},
): { unknownIds: string[] } {
  if (ops.length === 0) return { unknownIds: [] };
  const d = getDb();
  const selectLabels = d.prepare(
    "SELECT labelIds, unread FROM messages WHERE accountId = ? AND id = ?",
  );
  const delMsg = d.prepare("DELETE FROM messages WHERE accountId = ? AND id = ?");
  const delAllLabels = d.prepare(
    "DELETE FROM message_labels WHERE accountId = ? AND messageId = ?",
  );
  const delLabel = d.prepare(
    "DELETE FROM message_labels WHERE accountId = ? AND messageId = ? AND labelId = ?",
  );
  const insLabel = d.prepare(
    "INSERT OR IGNORE INTO message_labels (accountId, messageId, labelId) VALUES (?, ?, ?)",
  );
  const setLabels = d.prepare(
    "UPDATE messages SET labelIds = ?, unread = ?, starred = ? WHERE accountId = ? AND id = ?",
  );

  const counts: LabelCounts = new Map();
  const unknown = new Set<string>();
  const prior = new Map<string, Set<string>>();
  const current = new Map<string, Set<string> | null>();
  const labelsOf = (id: string): Set<string> | null => {
    if (!current.has(id)) {
      const row = selectLabels.get(accountId, id) as unknown as
        | { labelIds: string; unread: number }
        | undefined;
      const labels = row ? new Set(parseLabelIds(row.labelIds)) : null;
      if (counted && row && labels) addCounts(counts, labels, row.unread === 1, -1);
      if (labels) prior.set(id, new Set(labels));
      current.set(id, labels);
    }
    return current.get(id) ?? null;
  };
  const change = (id: string, labelIds: string[], add: boolean) => {
    const labels = labelsOf(id);
    if (!labels) {
      unknown.add(id);
      return;
    }
    for (const lid of labelIds) {
      if (add) labels.add(lid);
      else labels.delete(lid);
    }
  };

  const deletedIds = new Set<string>();
  d.exec("BEGIN");
  try {
    for (const op of ops) {
      if (op.kind !== "deleted") {
        change(op.id, op.labelIds, op.kind === "labelsAdded");
        continue;
      }
      deletedIds.add(op.id);
      unknown.delete(op.id);
      if (!labelsOf(op.id)) continue;
      delMsg.run(accountId, op.id);
      delAllLabels.run(accountId, op.id);
      current.set(op.id, null);
    }
    for (const [id, labels] of current) {
      if (!labels) continue;
      const before = prior.get(id)!;
      const next = keepPending ? withPendingLabelIds(accountId, id, [...labels]) : [...labels];
      const after = new Set(next);
      for (const lid of before) if (!after.has(lid)) delLabel.run(accountId, id, lid);
      for (const lid of after) if (!before.has(lid)) insLabel.run(accountId, id, lid);
      const unread = after.has("UNREAD");
      setLabels.run(
        JSON.stringify(next),
        unread ? 1 : 0,
        after.has("STARRED") ? 1 : 0,
        accountId,
        id,
      );
      if (counted) addCounts(counts, after, unread, 1);
    }
    if (counted) moveCounts(accountId, counts);
    refreshThreads(d);
    d.exec("COMMIT");
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }

  if (deletedIds.size > 0) recordDeleted(accountId, [...deletedIds]);
  return { unknownIds: [...unknown] };
}

export function setDraftId(accountId: string, messageId: string, draftId: string): void {
  getDb()
    .prepare("UPDATE messages SET draftId = ? WHERE accountId = ? AND id = ?")
    .run(draftId, accountId, messageId);
}

export function getDraftId(accountId: string, messageId: string, threadId?: string): string | null {
  const d = getDb();
  const own = d
    .prepare("SELECT draftId FROM messages WHERE accountId = ? AND id = ?")
    .get(accountId, messageId) as unknown as { draftId: string | null } | undefined;
  if (own?.draftId) return own.draftId;
  if (!threadId) return null;
  const inThread = d
    .prepare(
      `SELECT m.draftId AS draftId FROM messages m
         JOIN message_labels l ON l.accountId = m.accountId AND l.messageId = m.id AND l.labelId = 'DRAFT'
        WHERE m.accountId = ? AND m.threadId = ?`,
    )
    .all(accountId, threadId) as unknown as { draftId: string | null }[];
  // Another draft in the thread is never taken for this one.
  return inThread.length === 1 ? inThread[0]!.draftId : null;
}

export function filterUnknownIds(accountId: string, ids: string[]): string[] {
  if (ids.length === 0) return [];
  const d = getDb();
  const known = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = d
      .prepare(
        `SELECT id FROM messages WHERE accountId = ? AND id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .all(accountId, ...chunk) as unknown as { id: string }[];
    for (const r of rows) known.add(r.id);
  }
  return ids.filter((id) => !known.has(id));
}

export function getAllMessageLabels(accountId: string): Map<string, string[]> {
  const rows = getDb()
    .prepare("SELECT id, labelIds FROM messages WHERE accountId = ?")
    .all(accountId) as unknown as { id: string; labelIds: string }[];
  return new Map(rows.map((r) => [r.id, parseLabelIds(r.labelIds)]));
}

export function getMessageDates(accountId: string, ids: string[]): { id: string; date: number }[] {
  if (ids.length === 0) return [];
  const d = getDb();
  const out: { id: string; date: number }[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    out.push(
      ...(d
        .prepare(
          `SELECT id, date FROM messages WHERE accountId = ? AND id IN (${chunk.map(() => "?").join(", ")})`,
        )
        .all(accountId, ...chunk) as unknown as { id: string; date: number }[]),
    );
  }
  return out;
}

export function countAllMessages(accountId: string): number {
  const d = getDb();
  const row = d
    .prepare("SELECT COUNT(*) AS n FROM messages WHERE accountId = ?")
    .get(accountId) as unknown as { n: number };
  return row?.n ?? 0;
}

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

const HAS_LABEL =
  "EXISTS (SELECT 1 FROM message_labels ml WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = ?)";

/** A combined list's rule, an alias mailbox's with what tells its mail apart. */
export type ScopedRule = CombinedRule & { scope?: AliasScope };

function rulesWhere(rules: ScopedRule[]): { clause: string; params: string[] } {
  const parts: string[] = [];
  const params: string[] = [];
  for (const rule of rules) {
    const sub: string[] = ["m.accountId = ?"];
    params.push(rule.accountId);
    if (rule.scope) {
      const own = aliasWhere(rule.allOf[0], rule.scope);
      sub.push(own.clause);
      params.push(...own.params);
    }
    for (const labelId of rule.allOf) {
      sub.push(HAS_LABEL);
      params.push(labelId);
    }
    // Gmail semantics: spam/trash only surface when a rule asks for them.
    if (!rule.allOf.includes("SPAM") && !rule.allOf.includes("TRASH")) {
      sub.push(NOT_SPAM_TRASH);
    }
    if (rule.noneOf.length > 0) {
      sub.push(
        `NOT EXISTS (SELECT 1 FROM message_labels ml WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId IN (${rule.noneOf.map(() => "?").join(", ")}))`,
      );
      params.push(...rule.noneOf);
    }
    parts.push(`(${sub.join(" AND ")})`);
  }
  return { clause: parts.join(" OR "), params };
}

/**
 * Combined-view query: one row per thread having any message matching any of
 * the given per-account rules. Label ids are exact and account-scoped, so the
 * same label *name* in two accounts stays two distinct choices.
 */
export function getCombinedThreadsByRules(
  rules: ScopedRule[],
  offset: number,
  limit: number,
): { messages: MessageSummary[]; hasMore: boolean } {
  if (rules.length === 0) return { messages: [], hasMore: false };
  const d = getDb();
  const { clause, params } = rulesWhere(rules);
  const listed = !rules.some((r) => r.allOf.includes("SPAM") || r.allOf.includes("TRASH"));

  const rows = d
    .prepare(
      threadPageQuery(
        matchedPage(
          `
          SELECT DISTINCT m.accountId AS accountId, m.threadId AS threadId
            FROM messages m
           WHERE ${clause}
        `,
          rules.every((r) => r.allOf.includes("DRAFT")),
          listed,
        ),
        listed,
      ),
    )
    .all(...params, limit + 1, offset) as unknown as ThreadRow[];

  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).map(rowToThreadSummary), hasMore };
}

export function countCombinedByRules(rules: ScopedRule[]): { total: number; unread: number } {
  if (rules.length === 0) return { total: 0, unread: 0 };
  const d = getDb();
  const { clause, params } = rulesWhere(rules);

  const row = d
    .prepare(`
      SELECT COUNT(*) AS total,
             COALESCE(SUM(CASE WHEN EXISTS (
               SELECT 1 FROM message_labels ml
                WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = 'UNREAD'
             ) THEN 1 ELSE 0 END), 0) AS unread
        FROM messages m
       WHERE ${clause}
    `)
    .get(...params) as { total: number; unread: number } | undefined;

  return { total: row?.total ?? 0, unread: row?.unread ?? 0 };
}

function toFtsMatch(query: string, columns?: readonly string[]): string | null {
  const tokens = query
    .split(/\s+/)
    .map((t) => t.replace(/"/g, ""))
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  const expr = tokens.map((t, i) => `"${t}"${i === tokens.length - 1 ? "*" : ""}`).join(" ");
  return columns?.length ? `{${columns.join(" ")}} : (${expr})` : expr;
}

const FREE_TEXT_FTS_COLUMNS = ["subject", "fromName", "fromEmail", "snippet", "bodyText"] as const;
const RECIPIENT_FTS_COLUMNS = ["toField", "cc"] as const;

export type SearchScope = {
  labelId?: string;
  mailbox?: MailboxScope;
  rules?: ScopedRule[];
  recipientQuery?: string;
  unread?: boolean;
  starred?: boolean;
  important?: boolean;
  hasAttachments?: boolean;
  withinDays?: number;
  includeSpamTrash?: boolean;
};

/**
 * Local message-level search; accountId null searches every account. The scope
 * restricts results to the current view and/or structured filters — filters
 * work with an empty query too (browse-the-view-filtered), so the FTS match is
 * an optional condition rather than the query's spine.
 */
export function searchMessages(
  queryText: string,
  accountId: string | null,
  offset: number,
  limit: number,
  scope?: SearchScope,
): { messages: MessageSummary[]; hasMore: boolean } {
  const match = toFtsMatch(queryText, FREE_TEXT_FTS_COLUMNS);
  const recipientMatch = scope?.recipientQuery
    ? toFtsMatch(scope.recipientQuery, RECIPIENT_FTS_COLUMNS)
    : null;
  const hasFilters = Boolean(
    recipientMatch ||
    scope?.labelId ||
    scope?.unread ||
    scope?.starred ||
    scope?.important ||
    scope?.hasAttachments ||
    scope?.withinDays ||
    scope?.includeSpamTrash,
  );
  if (!match && !hasFilters) return { messages: [], hasMore: false };
  if (scope?.rules && scope.rules.length === 0) return { messages: [], hasMore: false };
  const d = getDb();
  const listed =
    !scope?.includeSpamTrash && scope?.labelId !== "SPAM" && scope?.labelId !== "TRASH";
  const conds: string[] = [];
  const params: (string | number)[] = [];
  if (match) {
    conds.push("m.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)");
    params.push(match);
  }
  if (recipientMatch) {
    conds.push("m.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)");
    params.push(recipientMatch);
  }
  if (accountId) {
    conds.push("m.accountId = ?");
    params.push(accountId);
  }
  if (scope?.rules) {
    const { clause, params: ruleParams } = rulesWhere(scope.rules);
    conds.push(`(${clause})`);
    params.push(...ruleParams);
  } else if (scope?.labelId && scope.labelId !== ALL_MAIL_LABEL_ID) {
    conds.push(HAS_LABEL);
    params.push(scope.labelId);
    if (listed) conds.push(NOT_SPAM_TRASH);
  } else if (listed) {
    conds.push(NOT_SPAM_TRASH);
  }
  if (scope?.mailbox) {
    const own = scopeWhere(scope.labelId, scope.mailbox);
    conds.push(own.clause);
    params.push(...own.params);
  }
  if (scope?.unread) conds.push("m.unread = 1");
  if (scope?.starred) conds.push("m.starred = 1");
  if (scope?.important) {
    conds.push(HAS_LABEL);
    params.push("IMPORTANT");
  }
  if (scope?.hasAttachments) conds.push("m.hasAttachments = 1");
  if (scope?.withinDays) {
    conds.push("m.date >= ?");
    params.push(Date.now() - scope.withinDays * 86_400_000);
  }
  const where = conds.length > 0 ? conds.join(" AND ") : "1";
  const rows = stmt(
    d,
    `
      SELECT ${SUMMARY_COLUMNS} FROM messages m
      WHERE ${where}
      ORDER BY m.date DESC
      LIMIT ? OFFSET ?
    `,
  ).all(...params, limit + 1, offset) as unknown as MessageRow[];
  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).map(rowToSummary), hasMore };
}

function parseAddressEntry(entry: string): { name: string; email: string } {
  const trimmed = entry.trim();
  const match = trimmed.match(/^(.*?)\s*<([^>]+)>$/);
  if (match) {
    return { name: match[1].trim().replace(/^"|"$/g, ""), email: match[2].trim() };
  }
  return { name: "", email: trimmed };
}

function splitAddressEntries(list: string): { name: string; email: string }[] {
  const out: { name: string; email: string }[] = [];
  let current = "";
  let inQuotes = false;
  for (const ch of list) {
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === "," && !inQuotes) {
      if (current.trim()) out.push(parseAddressEntry(current));
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) out.push(parseAddressEntry(current));
  return out.filter((e) => e.email.includes("@"));
}

/** The addresses in a To or Cc line, lower-cased, in order. */
export function addressList(list: string): string[] {
  return splitAddressEntries(list).map((entry) => entry.email.toLowerCase());
}

export function suggestContacts(queryText: string, limit: number): ContactSuggestion[] {
  const q = queryText.trim().toLowerCase();
  if (!q) return [];
  const d = getDb();
  const like = `%${q.replace(/([\\%_])/g, "\\$1")}%`;

  type Entry = { name: string; email: string; freq: number; lastDate: number };
  const byEmail = new Map<string, Entry>();
  const bump = (name: string, email: string, freq: number, date: number) => {
    const key = email.toLowerCase();
    if (!key.includes("@")) return;
    const existing = byEmail.get(key);
    if (!existing) {
      byEmail.set(key, { name, email, freq, lastDate: date });
      return;
    }
    existing.freq += freq;
    if (date > existing.lastDate) existing.lastDate = date;
    if (!existing.name && name) existing.name = name;
  };

  const fromRows = d
    .prepare(`
      SELECT fromEmail AS email, MAX(fromName) AS name, COUNT(*) AS freq, MAX(date) AS lastDate
        FROM messages
       WHERE fromEmail LIKE ? ESCAPE '\\' OR fromName LIKE ? ESCAPE '\\'
       GROUP BY lower(fromEmail)
    `)
    .all(like, like) as unknown as {
    email: string;
    name: string | null;
    freq: number;
    lastDate: number;
  }[];
  for (const r of fromRows) bump(r.name ?? "", r.email, r.freq, r.lastDate);

  const recipientRows = d
    .prepare(`
      SELECT toField, cc, date FROM messages
       WHERE toField LIKE ? ESCAPE '\\' OR cc LIKE ? ESCAPE '\\'
       ORDER BY date DESC LIMIT 400
    `)
    .all(like, like) as unknown as { toField: string; cc: string | null; date: number }[];
  for (const r of recipientRows) {
    const list = r.cc ? `${r.toField},${r.cc}` : r.toField;
    for (const entry of splitAddressEntries(list)) {
      if (entry.email.toLowerCase().includes(q) || entry.name.toLowerCase().includes(q)) {
        bump(entry.name, entry.email, 1, r.date);
      }
    }
  }

  return [...byEmail.values()]
    .sort((a, b) => b.freq - a.freq || b.lastDate - a.lastDate)
    .slice(0, limit)
    .map((e) => ({ name: e.name === e.email ? "" : e.name, email: e.email }));
}

export type AddressCounts = Map<string, number>;

export function getAddressEvidence(
  accountId: string,
  limit = 2000,
): { sentFrom: AddressCounts; receivedAt: AddressCounts } {
  const d = getDb();
  const recent = (labelId: string) =>
    d
      .prepare(`
        SELECT m.fromEmail, m.toField, m.cc FROM messages m
          JOIN message_labels l
            ON l.accountId = m.accountId AND l.messageId = m.id AND l.labelId = ?
         WHERE m.accountId = ?
         ORDER BY m.date DESC LIMIT ?
      `)
      .all(labelId, accountId, limit) as unknown as {
      fromEmail: string;
      toField: string;
      cc: string | null;
    }[];
  const count = (counts: AddressCounts, email: string) => {
    const key = email.trim().toLowerCase();
    if (key.includes("@")) counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  const sentFrom: AddressCounts = new Map();
  for (const row of recent("SENT")) count(sentFrom, row.fromEmail);
  const receivedAt: AddressCounts = new Map();
  for (const row of recent("INBOX")) {
    const list = row.cc ? `${row.toField},${row.cc}` : row.toField;
    for (const entry of splitAddressEntries(list)) count(receivedAt, entry.email);
  }
  return { sentFrom, receivedAt };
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

export interface SyncStateRow {
  historyId: string | null;
  fullSyncDone: boolean;
  lastSyncAt: number | null;
}

export function getSyncState(accountId: string): SyncStateRow {
  const d = getDb();
  const row = d
    .prepare("SELECT historyId, fullSyncDone, lastSyncAt FROM sync_state WHERE accountId = ?")
    .get(accountId) as unknown as
    | { historyId: string | null; fullSyncDone: number; lastSyncAt: number | null }
    | undefined;
  if (!row) return { historyId: null, fullSyncDone: false, lastSyncAt: null };
  return {
    historyId: row.historyId,
    fullSyncDone: row.fullSyncDone === 1,
    lastSyncAt: row.lastSyncAt,
  };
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

export function getKv(key: string): string | null {
  const d = getDb();
  const row = d.prepare("SELECT value FROM kv WHERE key = ?").get(key) as unknown as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setKv(key: string, value: string): void {
  const d = getDb();
  d.prepare(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

export function setSyncState(accountId: string, patch: Partial<SyncStateRow>): void {
  const d = getDb();
  const current = getSyncState(accountId);
  const next = {
    historyId: patch.historyId !== undefined ? patch.historyId : current.historyId,
    fullSyncDone: patch.fullSyncDone !== undefined ? patch.fullSyncDone : current.fullSyncDone,
    lastSyncAt: patch.lastSyncAt !== undefined ? patch.lastSyncAt : current.lastSyncAt,
  };
  d.prepare(`
    INSERT INTO sync_state (accountId, historyId, fullSyncDone, lastSyncAt)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(accountId) DO UPDATE SET
      historyId    = excluded.historyId,
      fullSyncDone = excluded.fullSyncDone,
      lastSyncAt   = excluded.lastSyncAt
  `).run(accountId, next.historyId, next.fullSyncDone ? 1 : 0, next.lastSyncAt);
}

export function setSyncCheckpoint(
  accountId: string,
  patch: Partial<SyncStateRow>,
  entries: Record<string, string>,
): void {
  inTransaction(() => {
    setSyncState(accountId, patch);
    for (const [key, value] of Object.entries(entries)) setKv(key, value);
  });
}

export function removeAccountData(accountId: string): void {
  const d = getDb();
  d.exec("BEGIN");
  try {
    d.prepare("DELETE FROM messages WHERE accountId = ?").run(accountId);
    d.prepare("DELETE FROM message_labels WHERE accountId = ?").run(accountId);
    d.prepare("DELETE FROM labels WHERE accountId = ?").run(accountId);
    d.prepare("DELETE FROM sync_state WHERE accountId = ?").run(accountId);
    // Per-account sync bookkeeping (resume cursor, history seed, backfill flag,
    // push watch):
    // a re-added account must start its first sync from scratch.
    const kvKeys = [
      "fullSyncCursor",
      "fullSyncSeed",
      "fullSyncRefresh",
      "replayFrom",
      "spamTrashBackfilled",
      "gmailWatch",
      "imapSync",
      "imapTrashedFrom",
      "imapDeliveredTo",
    ].map((prefix) => `${prefix}:${accountId}`);
    d.prepare(`DELETE FROM kv WHERE key IN (${kvKeys.map(() => "?").join(", ")})`).run(...kvKeys);
    d.exec("COMMIT");
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }
  recentlyDeleted.delete(accountId);
}
