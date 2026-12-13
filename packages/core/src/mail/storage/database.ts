import { platform, type SqlDatabase } from "../../runtime/platform.ts";
import { refreshThreads } from "./thread-index.ts";

const MAIL_SCHEMA_VERSION = 2;

const initialized = new WeakSet<SqlDatabase>();

export function getDb(): SqlDatabase {
  const handle = platform().database();
  if (initialized.has(handle)) return handle;

  const versionRow = handle.prepare("PRAGMA user_version").get() as
    | { user_version?: number }
    | undefined;
  if (versionRow?.user_version === MAIL_SCHEMA_VERSION) {
    initialized.add(handle);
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
  initialized.add(handle);
  return handle;
}

export function inTransaction(fn: () => void): void {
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
