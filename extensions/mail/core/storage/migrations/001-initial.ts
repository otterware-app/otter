import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { script } from "@otter/runtime/sql-client";

// An app from before numbered migrations looks for this, on a computer moved back to it.
const SCHEMA_VERSION = 3;

/** Also brings a database from before numbered migrations here, whichever columns it has. */
export const initial = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [version] = yield* sql`PRAGMA user_version`;
  if (version?.user_version === SCHEMA_VERSION) return;

  yield* script(`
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
  yield* script("UPDATE messages SET threadId = id WHERE threadId = '';");

  const messageCols = new Set(
    (yield* sql`SELECT name FROM pragma_table_info('messages')`).map((column) => column.name),
  );
  if (!messageCols.has("messageIdHeader")) {
    yield* script("ALTER TABLE messages ADD COLUMN messageIdHeader TEXT;");
  }
  if (!messageCols.has("referencesHeader")) {
    yield* script("ALTER TABLE messages ADD COLUMN referencesHeader TEXT;");
  }
  if (!messageCols.has("draftId")) {
    yield* script("ALTER TABLE messages ADD COLUMN draftId TEXT;");
  }
  if (!messageCols.has("draftSessionKey")) {
    yield* script("ALTER TABLE messages ADD COLUMN draftSessionKey TEXT;");
  }
  // Offline body downloads that failed: retried with backoff instead of on
  // every sync (a message Gmail can't serve would otherwise block the queue).
  if (!messageCols.has("bodyAttempts")) {
    yield* script("ALTER TABLE messages ADD COLUMN bodyAttempts INTEGER NOT NULL DEFAULT 0;");
  }
  if (!messageCols.has("bodyRetryAt")) {
    yield* script("ALTER TABLE messages ADD COLUMN bodyRetryAt INTEGER NOT NULL DEFAULT 0;");
  }
  if (!messageCols.has("bcc")) {
    yield* script("ALTER TABLE messages ADD COLUMN bcc TEXT;");
    // Re-read legacy drafts before editing: their cached bodies omitted Bcc.
    yield* script(`UPDATE messages SET detailFetched = 0 WHERE EXISTS
      (SELECT 1 FROM message_labels l WHERE l.accountId = messages.accountId AND l.messageId = messages.id AND l.labelId = 'DRAFT')`);
  }
  if (!messageCols.has("draftRevision")) {
    yield* script("ALTER TABLE messages ADD COLUMN draftRevision TEXT;");
    yield* script(`UPDATE messages SET detailFetched = 0
      WHERE EXISTS (SELECT 1 FROM message_labels l WHERE l.accountId = messages.accountId AND l.messageId = messages.id AND l.labelId = 'DRAFT')
        AND EXISTS (SELECT 1 FROM kv WHERE key = 'outlookPeeked:' || messages.accountId)`);
  }
  // Address sets (addressSet), for alias mailboxes' mail.
  if (!messageCols.has("deliveredTo")) {
    yield* script("ALTER TABLE messages ADD COLUMN deliveredTo TEXT;");
  }
  if (!messageCols.has("recipients")) {
    yield* script("ALTER TABLE messages ADD COLUMN recipients TEXT;");
  }
  if (!messageCols.has("replyTo")) {
    yield* script("ALTER TABLE messages ADD COLUMN replyTo TEXT;");
    // Cached details never kept Reply-To: read them again, so replies go where senders asked.
    yield* script("UPDATE messages SET detailFetched = 0;");
  }
  // Outlook drafts edited elsewhere kept the body first cached (empty, often): read them again.
  if ((yield* sql`SELECT 1 FROM kv WHERE key = 'outlookDraftBodiesReread'`).length === 0) {
    yield* script(`UPDATE messages SET detailFetched = 0 WHERE draftRevision IS NOT NULL;
      INSERT INTO kv (key, value) VALUES ('outlookDraftBodiesReread', '1');`);
  }
  yield* script(
    "CREATE INDEX IF NOT EXISTS idx_messages_undownloaded ON messages (accountId, detailFetched, date DESC);",
  );

  yield* script(`
    CREATE INDEX IF NOT EXISTS idx_messages_unread
      ON messages (accountId, COALESCE(messageIdHeader, id), id) WHERE unread = 1;
  `);
  // Each thread's place in every list it's in (`getThreadsPage`), recomputed for threads whose
  // messages or labels changed (`stale_threads`, `refreshThreads`).
  const threadLabelsExist =
    (yield* sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'thread_labels'`)
      .length > 0;
  yield* script(`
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
    yield* script("INSERT INTO stale_threads SELECT DISTINCT accountId, threadId FROM messages;");
  }

  const ftsReady = (yield* sql`PRAGMA table_info(messages_fts)`).some((c) => c.name === "toField");
  if (!ftsReady) {
    yield* script(`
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
  yield* script(`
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
    yield* script("INSERT INTO messages_fts(messages_fts) VALUES('rebuild');");
  }

  yield* script(`PRAGMA user_version = ${SCHEMA_VERSION};`);
});
