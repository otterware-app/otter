-- Every table and trigger of a database from the last app before numbered migrations.
CREATE TABLE messages (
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
      detailFetched  INTEGER NOT NULL DEFAULT 0, messageIdHeader TEXT, referencesHeader TEXT, draftId TEXT, draftSessionKey TEXT, bodyAttempts INTEGER NOT NULL DEFAULT 0, bodyRetryAt INTEGER NOT NULL DEFAULT 0, bcc TEXT, draftRevision TEXT, deliveredTo TEXT, recipients TEXT, replyTo TEXT,
      PRIMARY KEY (accountId, id)
    );
CREATE INDEX idx_messages_account_date ON messages (accountId, date DESC);
CREATE INDEX idx_messages_account_thread ON messages (accountId, threadId, date);
CREATE TABLE message_labels (
      accountId TEXT NOT NULL,
      messageId TEXT NOT NULL,
      labelId   TEXT NOT NULL,
      PRIMARY KEY (accountId, messageId, labelId)
    );
CREATE INDEX idx_mlabels_lookup ON message_labels (accountId, labelId, messageId);
CREATE TABLE labels (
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
CREATE TABLE sync_state (
      accountId    TEXT PRIMARY KEY,
      historyId    TEXT,
      fullSyncDone INTEGER NOT NULL DEFAULT 0,
      lastSyncAt   INTEGER
    );
CREATE TABLE kv (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
CREATE INDEX idx_messages_undownloaded ON messages (accountId, detailFetched, date DESC);
CREATE INDEX idx_messages_unread
      ON messages (accountId, COALESCE(messageIdHeader, id), id) WHERE unread = 1;
CREATE TABLE thread_labels (
      accountId TEXT NOT NULL,
      threadId  TEXT NOT NULL,
      labelId   TEXT NOT NULL,
      sortDate  INTEGER NOT NULL,
      PRIMARY KEY (accountId, threadId, labelId)
    );
CREATE INDEX idx_thread_labels_page ON thread_labels (accountId, labelId, sortDate, threadId);
CREATE TABLE stale_threads (accountId TEXT NOT NULL, threadId TEXT NOT NULL);
CREATE TRIGGER threads_stale_mi AFTER INSERT ON messages BEGIN
      INSERT INTO stale_threads VALUES (new.accountId, new.threadId);
    END;
CREATE TRIGGER threads_stale_md AFTER DELETE ON messages BEGIN
      INSERT INTO stale_threads VALUES (old.accountId, old.threadId);
    END;
CREATE TRIGGER threads_stale_mu AFTER UPDATE OF accountId, threadId, date ON messages
      WHEN old.accountId IS NOT new.accountId OR old.threadId IS NOT new.threadId OR old.date IS NOT new.date
    BEGIN
      INSERT INTO stale_threads VALUES (old.accountId, old.threadId), (new.accountId, new.threadId);
    END;
CREATE TRIGGER threads_stale_li AFTER INSERT ON message_labels BEGIN
      INSERT INTO stale_threads
        SELECT accountId, threadId FROM messages WHERE accountId = new.accountId AND id = new.messageId;
    END;
CREATE TRIGGER threads_stale_ld AFTER DELETE ON message_labels BEGIN
      INSERT INTO stale_threads
        SELECT accountId, threadId FROM messages WHERE accountId = old.accountId AND id = old.messageId;
    END;
CREATE TRIGGER threads_stale_lu AFTER UPDATE ON message_labels BEGIN
      INSERT INTO stale_threads
        SELECT accountId, threadId FROM messages
         WHERE accountId IN (old.accountId, new.accountId) AND id IN (old.messageId, new.messageId);
    END;
CREATE VIRTUAL TABLE messages_fts USING fts5(
        subject, fromName, fromEmail, toField, cc, snippet, bodyText,
        content='messages', content_rowid='rowid'
      );
CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid, subject, fromName, fromEmail, toField, cc, snippet, bodyText)
      VALUES (new.rowid, new.subject, new.fromName, new.fromEmail, new.toField, new.cc, new.snippet, new.bodyText);
    END;
CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, subject, fromName, fromEmail, toField, cc, snippet, bodyText)
      VALUES ('delete', old.rowid, old.subject, old.fromName, old.fromEmail, old.toField, old.cc, old.snippet, old.bodyText);
    END;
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
CREATE TABLE mail_schedule (
    id TEXT PRIMARY KEY, accountId TEXT NOT NULL, kind TEXT NOT NULL,
    dueAt INTEGER NOT NULL, state TEXT NOT NULL, subject TEXT NOT NULL,
    threadId TEXT, payload TEXT, error TEXT, serverId TEXT
  );
CREATE TABLE mail_schedule_origins (id TEXT PRIMARY KEY, mailboxKey TEXT NOT NULL);
CREATE TRIGGER mail_schedule_origin_cleanup AFTER DELETE ON mail_schedule
    BEGIN DELETE FROM mail_schedule_origins WHERE id = old.id; END;
CREATE TABLE agent_entries (
      key TEXT PRIMARY KEY,
      value TEXT,
      chat TEXT,
      position INTEGER,
      role TEXT,
      text TEXT,
      updated INTEGER
    );
CREATE INDEX agent_entries_turns ON agent_entries (chat, position);
CREATE INDEX agent_entries_updated ON agent_entries (updated);
CREATE TABLE agent_unconfirmed (key TEXT PRIMARY KEY);
CREATE TABLE agent_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, mutation TEXT NOT NULL);
CREATE TABLE agent_outbox_groups (first_id INTEGER PRIMARY KEY, size INTEGER NOT NULL);
CREATE TABLE agent_sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE extension_catalog (
      owner TEXT PRIMARY KEY, revision INTEGER NOT NULL, installs TEXT NOT NULL
    );
CREATE TABLE extension_items (
      owner TEXT NOT NULL, extension TEXT NOT NULL, connection TEXT NOT NULL,
      id TEXT PRIMARY KEY, title TEXT NOT NULL, folded TEXT NOT NULL, completed INTEGER NOT NULL, created INTEGER NOT NULL
    );
CREATE INDEX extension_connection ON extension_items(owner, extension, connection, created);
CREATE TABLE calendar_meta (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
CREATE TABLE calendar_events (
      accountId  TEXT NOT NULL,
      calendarId TEXT NOT NULL,
      id         TEXT NOT NULL,
      startMs    INTEGER NOT NULL,
      endMs      INTEGER NOT NULL,
      seriesId   TEXT,
      event      TEXT NOT NULL,
      PRIMARY KEY (accountId, calendarId, id)
    );
CREATE INDEX idx_calendar_events_start
      ON calendar_events (accountId, calendarId, startMs);
CREATE TABLE calendar_windows (
      accountId  TEXT NOT NULL,
      calendarId TEXT NOT NULL,
      fromMs     INTEGER NOT NULL,
      toMs       INTEGER NOT NULL,
      token      TEXT,
      PRIMARY KEY (accountId, calendarId)
    );
CREATE TABLE calendar_lists (
      accountId TEXT PRIMARY KEY,
      list      TEXT NOT NULL
    );
PRAGMA user_version = 3;
INSERT INTO calendar_meta VALUES ('schemaVersion', '1');
INSERT INTO kv VALUES ('outlookDraftBodiesReread', '1');
