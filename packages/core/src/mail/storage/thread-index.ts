import { type SqlDatabase } from "../../runtime/platform.ts";
import { ALL_MAIL_LABEL_ID } from "@otter/contracts/mail-model";
import { notInBins } from "./scope.ts";
import { SUMMARY_COLUMNS } from "./rows.ts";
import { stmt } from "../../runtime/sqlite.ts";

export const kept = (listed: boolean, alias: string) => (listed ? `AND ${notInBins(alias)}` : "");

/**
 * One row per thread of `pageSql`, a page of (accountId, threadId, sortDate): rollups
 * (count/unread/starred/labels) and the representative row (the thread's latest message)
 * are computed over every locally-cached message of the thread, so e.g. an Inbox thread
 * counts your sent replies like Gmail does; with `listed`, only those outside Trash and
 * Junk, which views other than those leave out (as Gmail's and Outlook's own conversations do).
 */
export function threadPageQuery(pageSql: string, listed: boolean): string {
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
export function matchedPage(matchedSql: string, draftsView: boolean, listed: boolean): string {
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

export const hasStaleThreads = (d: SqlDatabase) =>
  stmt(d, "SELECT 1 FROM stale_threads LIMIT 1").get() !== undefined;

/**
 * Brings `thread_labels` up to date for the threads changed since: a row for each label a
 * thread has a message in (one outside Trash and Junk, but for those two), and one for All
 * Mail, with the date the list sorts it by, as `matchedPage` computes it. Each write's
 * transaction runs it for what it changed, so no read waits on thousands of threads at once
 * (a sync writes in small batches); a read catches up on writes made outside one.
 */
export function refreshThreads(d: SqlDatabase): void {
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
