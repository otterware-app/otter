import { recordKey } from "@otter/contracts/formats";
import * as FiberSet from "effect/FiberSet";
import { periodic, subscribe, supervised } from "@otter/runtime/background";
import { backendCache } from "@otter/runtime/cache";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as S from "effect/Schema";
import { evaluate } from "@otter/runtime/effects";
import { cacheSent, sendNew } from "../delivery.ts";
import { landLabelChange, type MailSchedule } from "@otter/contracts";
import { imapMailboxKey, type ImapSettings } from "@otter/contracts/mail";
import { broadcast } from "@otter/runtime/events";
import { UserError } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";
import { databaseFor, stmt, transaction } from "@otter/runtime/sqlite";
import { capabilitiesOf, providerFor } from "../providers/index.ts";
import {
  SendUncertain,
  type OutgoingMail,
  type ScheduleOutcome,
  type SubmissionContext,
} from "../providers/provider.ts";
import {
  assertMailboxActive,
  getAccount,
  imapSettingsOf,
} from "@otter/runtime/connections/account-store";
import { restoreDeliveryDraft } from "../storage/delivery-receipts.ts";
import { assertMailEnabled, mailAvailable, mailEnabled } from "../visibility.ts";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import * as store from "../storage/mail-store.ts";
import { updateDockBadge } from "./notifier.ts";

// The backend is single-owner (a utility process, or the elected web worker).
// SQLite commits the claim before a send: a crash must never automatically resend it.
// `serverId`: the message a server holds and sends itself (Outlook).
const db = databaseFor((storage) => {
  storage.exec(`CREATE TABLE IF NOT EXISTS mail_schedule (
    id TEXT PRIMARY KEY, accountId TEXT NOT NULL, kind TEXT NOT NULL,
    dueAt INTEGER NOT NULL, state TEXT NOT NULL, subject TEXT NOT NULL,
    threadId TEXT, payload TEXT, error TEXT, serverId TEXT
  )`);
  const columns = storage.prepare("SELECT name FROM pragma_table_info('mail_schedule')").all();
  if (!columns.some((c) => c.name === "serverId")) {
    storage.exec("ALTER TABLE mail_schedule ADD COLUMN serverId TEXT");
  }
  // Installed clients insert into mail_schedule positionally.
  storage.exec(`
    CREATE TABLE IF NOT EXISTS mail_schedule_origins (id TEXT PRIMARY KEY, mailboxKey TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS mail_schedule_origin_cleanup AFTER DELETE ON mail_schedule
    BEGIN DELETE FROM mail_schedule_origins WHERE id = old.id; END;
  `);
});

function mirror(accountId: string, messageId: string, add: string[], remove: string[]): void {
  const prior = store.getMessageLabelIds(accountId, messageId);
  if (!prior) return;
  const archiveFolder = capabilitiesOf(accountId)?.archiveFolder;
  const landed = landLabelChange(prior, add, remove, { archiveFolder });
  store.applyLabelChange(accountId, messageId, landed.add, landed.remove);
}

function changed() {
  broadcast("gmail:schedule-changed");
  broadcast("gmail:mail-changed");
  updateDockBadge();
}

export function futureTime(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(new Date(value).getTime()) ||
    value <= Date.now()
  ) {
    throw new Error("Choose a date and time in the future.");
  }
  return value;
}

/** The messages a snoozed conversation had in the inbox. */
const snoozed = S.mutable(S.Array(S.String));
const decodeSnoozed = S.decodeUnknownSync(snoozed);

const RECONNECT_ORIGINAL = "Reconnect the original mailbox to recover this item.";

export function markMailboxSchedulesForReview(accountId: string, previous: ImapSettings): void {
  const storage = db();
  const updated = transaction(storage, () => {
    // Keep the first owner through successive switches, including interrupted restores.
    const marked = storage
      .prepare(`INSERT INTO mail_schedule_origins (id, mailboxKey)
        SELECT id, ? FROM mail_schedule WHERE accountId = ?
        ON CONFLICT(id) DO NOTHING`)
      .run(imapMailboxKey(previous), accountId);
    const paused = storage
      .prepare(`UPDATE mail_schedule SET state = 'failed', error = 'Mailbox settings changed.'
        WHERE accountId = ? AND state != 'failed'`)
      .run(accountId);
    return marked.changes || paused.changes;
  });
  if (!updated) return;
  broadcast("gmail:schedule-changed");
  broadcast("gmail:schedule-failed");
}

const scheduledMail = S.StructWithRest(
  S.Struct({
    draftId: S.optional(S.String),
    from: S.optional(S.String),
    to: S.String,
    cc: S.optional(S.String),
    bcc: S.optional(S.String),
    subject: S.String,
    body: S.String,
    bodyHtml: S.optional(S.String),
    threadId: S.optional(S.String),
    inReplyTo: S.optional(S.String),
    references: S.optional(S.String),
    attachments: S.optional(
      S.mutable(
        S.Array(
          S.StructWithRest(
            S.Struct({
              key: S.optional(S.String),
              name: S.String,
              mimeType: S.String,
              size: S.Finite,
              base64: S.String,
            }),
            [S.Record(recordKey, S.Unknown)],
          ),
        ),
      ),
    ),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const decodeScheduledMail = S.decodeUnknownSync(scheduledMail);

const scheduleRow = S.StructWithRest(
  S.Struct({
    id: S.String,
    accountId: S.String,
    kind: S.Literals(["send", "snooze"]),
    dueAt: S.Finite,
    state: S.Literals(["pending", "running", "failed"]),
    subject: S.String,
    threadId: S.NullOr(S.String),
    error: S.NullOr(S.String),
    serverId: S.NullOr(S.String),
    originalMailbox: S.NullOr(S.String),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const decodeScheduleRow = S.decodeUnknownResult(scheduleRow);

function schedules() {
  const rows = stmt(
    db(),
    `SELECT id, accountId, kind, dueAt, state, subject, threadId, error, serverId,
              mailboxKey AS originalMailbox
         FROM mail_schedule LEFT JOIN mail_schedule_origins USING (id)
        ORDER BY dueAt`,
  ).all();
  return rows.flatMap((value): { entry: MailSchedule; blocked: boolean }[] => {
    const parsed = decodeScheduleRow(value);
    if (parsed._tag === "Failure") return [];
    const { originalMailbox, serverId, ...row } = parsed.success;
    const entry: MailSchedule = { ...row, onServer: serverId !== null };
    if (originalMailbox !== null) {
      const current = imapSettingsOf(entry.accountId);
      if (!current || imapMailboxKey(current) !== originalMailbox) {
        entry.state = "failed";
        entry.subject = entry.kind === "send" ? "Scheduled message" : "Snoozed conversation";
        entry.threadId = null;
        entry.error = RECONNECT_ORIGINAL;
        return [{ entry, blocked: true }];
      }
    }
    return [{ entry, blocked: false }];
  });
}

export function listSchedules(): MailSchedule[] {
  return schedules().map(({ entry }) => entry);
}

export class ScheduledOnServer extends SendUncertain {
  constructor(
    readonly serverId: string,
    cause: unknown,
  ) {
    super({ cause });
  }
}

/** Queues a send. Returns true when the server holds it. */
export const scheduleSend = Effect.fnUntraced(function* (
  accountId: string,
  mail: OutgoingMail,
  dueAt: number,
  draftId?: string,
  ...submission: [context?: SubmissionContext]
): Effect.fn.Return<boolean, Error | SendUncertain> {
  const { owner, provider } = yield* evaluate(() => {
    futureTime(dueAt);
    assertMailboxActive(accountId);
    return { owner: mailboxSession(accountId), provider: providerFor(accountId) };
  });
  const held = provider.scheduleSend
    ? yield* provider.scheduleSend(accountId, mail, dueAt, draftId, ...submission)
    : null;
  yield* evaluate(owner.assertActive);
  yield* evaluate(() =>
    db()
      .prepare(`INSERT INTO mail_schedule (id,accountId,kind,dueAt,state,subject,threadId,payload,serverId)
        VALUES (?, ?, 'send', ?, 'pending', ?, ?, ?, ?)`)
      .run(
        crypto.randomUUID(),
        accountId,
        dueAt,
        mail.subject,
        mail.threadId ?? null,
        JSON.stringify(mail),
        held ? held.messageId : null,
      ),
  ).pipe(Effect.mapError((error) => (held ? new ScheduledOnServer(held.messageId, error) : error)));
  changed();
  return !!held;
});

/** A send that may have gone out stays here for review, beside its draft (never a second one). */
export function holdForReview(
  accountId: string,
  mail: OutgoingMail,
  draftId?: string,
  serverId?: string,
): void {
  db()
    .prepare(`INSERT INTO mail_schedule (id,accountId,kind,dueAt,state,subject,threadId,payload,error,serverId)
      VALUES (?, ?, 'send', ?, 'failed', ?, ?, ?, ?, ?)`)
    .run(
      crypto.randomUUID(),
      accountId,
      Date.now(),
      mail.subject,
      mail.threadId ?? null,
      JSON.stringify({ ...mail, draftId }),
      new SendUncertain().message,
      serverId ?? null,
    );
  changed();
}

function failed(id: string, error: unknown) {
  db()
    .prepare("UPDATE mail_schedule SET state = 'failed', error = ? WHERE id = ?")
    .run(error instanceof Error ? error.message : String(error), id);
  changed();
  broadcast("gmail:schedule-failed");
}

export const snoozeThread = Effect.fn("Mail.snoozeThread")(function* (
  accountId: string,
  threadId: string,
  dueAt: number,
) {
  const owner = yield* evaluate(() => {
    futureTime(dueAt);
    assertMailboxActive(accountId);
    return mailboxSession(accountId);
  });
  const account = yield* getAccount(accountId);
  if (!account) return yield* Effect.fail(new Error("Mailbox no longer exists."));
  const id = yield* evaluate(() => {
    owner.assertActive();
    return startSnooze(accountId, threadId, dueAt);
  });
  const archive = Effect.gen(function* () {
    yield* evaluate(owner.assertActive);
    yield* providerFor(accountId).modifyThread(accountId, threadId, { removeLabelIds: ["INBOX"] });
    yield* evaluate(() => {
      owner.assertActive();
      for (const m of store.getThreadMessages(accountId, threadId))
        mirror(accountId, m.id, [], ["INBOX"]);
      db().prepare("UPDATE mail_schedule SET state = 'pending' WHERE id = ?").run(id);
      changed();
    });
  });
  // Stopping halfway would leave it "running".
  yield* Effect.uninterruptible(archive).pipe(
    Effect.tapError((error) =>
      evaluate(() => {
        if (owner.current()) failed(id, error);
      }),
    ),
  );
});

function startSnooze(accountId: string, threadId: string, dueAt: number): string {
  if (
    listSchedules().some(
      (s) => s.accountId === accountId && s.threadId === threadId && s.kind === "snooze",
    )
  ) {
    throw new Error("This conversation is already snoozed. Manage it in Scheduled & snoozed.");
  }
  const rows = store.getThreadMessages(accountId, threadId);
  // What's in Trash or Junk isn't part of the conversation the inbox lists.
  const listed = rows.filter((m) => !m.labelIds.some((l) => l === "TRASH" || l === "SPAM"));
  if (!listed.some((m) => m.labelIds.includes("INBOX"))) {
    throw new Error("Only conversations in the inbox can be snoozed.");
  }
  const id = crypto.randomUUID();
  db()
    .prepare(`INSERT INTO mail_schedule (id,accountId,kind,dueAt,state,subject,threadId,payload)
      VALUES (?, ?, 'snooze', ?, 'running', ?, ?, ?)`)
    .run(
      id,
      accountId,
      dueAt,
      rows[0].subject,
      threadId,
      JSON.stringify(rows.filter((m) => m.labelIds.includes("INBOX")).map((m) => m.id)),
    );
  changed();
  return id;
}

const wake = Effect.fnUntraced(function* (entry: MailSchedule, owner: MailboxSession) {
  const { accountId } = entry;
  const { provider, cached } = yield* evaluate(() => {
    owner.assertActive();
    return {
      provider: providerFor(accountId),
      cached: store.getThreadMessages(accountId, entry.threadId!),
    };
  });
  // Read current metadata so trash/deletions elsewhere are never resurrected.
  const fresh = yield* provider.getSummaries(
    accountId,
    cached.map((m) => m.id),
  );
  const inboxIds = yield* evaluate(() => {
    owner.assertActive();
    store.upsertMessages(accountId, fresh);
    const row = db().prepare("SELECT payload FROM mail_schedule WHERE id = ?").get(entry.id);
    return new Set(row?.payload ? decodeSnoozed(JSON.parse(String(row.payload))) : []);
  });
  for (const m of fresh) {
    if (m.labelIds.some((l) => ["TRASH", "SPAM", "DRAFT"].includes(l))) continue;
    if (m.labelIds.includes("SENT") && !inboxIds.has(m.id)) continue;
    yield* provider.modifyMessage(accountId, m.id, { addLabelIds: ["INBOX"] });
    yield* evaluate(() => {
      owner.assertActive();
      mirror(accountId, m.id, ["INBOX"], []);
    });
  }
});

function claim(id: string) {
  const item = schedules().find((s) => s.entry.id === id);
  if (!item) throw new Error("This item is no longer scheduled.");
  if (item.blocked) throw new UserError(RECONNECT_ORIGINAL);
  const { entry } = item;
  assertMailboxActive(entry.accountId);
  assertMailEnabled(entry.accountId);
  const owner = mailboxSession(entry.accountId);
  if (
    !db()
      .prepare(
        "UPDATE mail_schedule SET state = 'running', error = NULL WHERE id = ? AND state != 'running'",
      )
      .run(id).changes
  ) {
    throw new Error("This item is already being processed.");
  }
  changed();
  return { entry, owner };
}

/** Puts a send that was called off back in Drafts, unless its draft is still there. */
const restoreDraft = Effect.fnUntraced(function* (
  id: string,
  owner: MailboxSession,
  { draftId, ...mail }: OutgoingMail & { draftId?: string },
) {
  const { accountId } = owner;
  const provider = providerFor(accountId);
  const kept = draftId ? (yield* provider.getDraftVersion(accountId, draftId)) !== null : false;
  yield* evaluate(owner.assertActive);
  if (kept && draftId) return yield* evaluate(() => restoreDeliveryDraft(accountId, draftId));
  const draft = yield* provider.saveDraft(accountId, mail);
  yield* evaluate(() => {
    owner.assertActive();
    db().prepare("DELETE FROM mail_schedule WHERE id = ?").run(id);
  });
  const { messageId } = draft;
  if (!messageId) return;
  // The draft exists: if this fails, sync brings it into the cache.
  yield* provider.getSummaries(accountId, [messageId]).pipe(
    Effect.flatMap((rows) =>
      evaluate(() => {
        if (!owner.current()) return;
        store.upsertMessages(accountId, rows, { counted: true });
        store.setDraftId(accountId, messageId, draft.draftId);
      }),
    ),
    Effect.ignore,
  );
});

const cancelSend = Effect.fnUntraced(function* (id: string, owner: MailboxSession) {
  const { accountId } = owner;
  const { mail, serverId } = yield* evaluate(() => {
    const row = db().prepare("SELECT payload, serverId FROM mail_schedule WHERE id = ?").get(id)!;
    return {
      mail: decodeScheduledMail(JSON.parse(String(row.payload))),
      serverId: row.serverId == null ? null : String(row.serverId),
    };
  });
  let outcome: ScheduleOutcome = "cancelled";
  if (serverId !== null) {
    outcome = yield* providerFor(accountId).cancelScheduledSend!(accountId, serverId);
    yield* evaluate(() => {
      owner.assertActive();
      db().prepare("UPDATE mail_schedule SET serverId = NULL WHERE id = ?").run(id);
    });
  }
  if (outcome === "cancelled") yield* restoreDraft(id, owner, mail);
  return outcome;
});

export const cancelSchedule = Effect.fn("Mail.cancelSchedule")(function* (id: string) {
  const { entry, owner } = yield* evaluate(() => claim(id));
  const cancel = Effect.gen(function* () {
    yield* evaluate(owner.assertActive);
    const outcome =
      entry.kind === "send"
        ? yield* cancelSend(id, owner)
        : yield* Effect.as(wake(entry, owner), undefined);
    yield* evaluate(() => {
      owner.assertActive();
      db().prepare("DELETE FROM mail_schedule WHERE id = ?").run(id);
      changed();
    });
    return outcome;
  });
  // Once claimed, it ends cancelled or failed: stopping halfway would leave it "running".
  return yield* Effect.uninterruptible(cancel).pipe(
    Effect.tapError((error) =>
      evaluate(() => {
        if (owner.current()) failed(id, error);
      }),
    ),
  );
});

export function removeAccountSchedules(accountId: string, notify = true): void {
  db().prepare("DELETE FROM mail_schedule WHERE accountId = ?").run(accountId);
  if (notify) changed();
}

const lock = backendCache(() => Semaphore.makeUnsafe(1));

const runSchedule = Effect.fn("Mail.runSchedule")(function* (
  entry: MailSchedule,
  owner: MailboxSession,
) {
  if (!owner.current()) return;
  if (entry.kind === "send") {
    const { mail, provider } = yield* evaluate(() => {
      const row = db().prepare("SELECT payload FROM mail_schedule WHERE id = ?").get(entry.id)!;
      return {
        mail: decodeScheduledMail(JSON.parse(String(row.payload))),
        provider: providerFor(entry.accountId),
      };
    });
    const result = yield* sendNew(provider, entry.accountId, mail);
    if (!owner.current()) return;
    // Commit completion before best-effort cache work.
    yield* evaluate(() => db().prepare("DELETE FROM mail_schedule WHERE id = ?").run(entry.id));
    yield* cacheSent(provider, owner, result.messageId);
  } else {
    yield* wake(entry, owner);
    if (!owner.current()) return;
    yield* evaluate(() => db().prepare("DELETE FROM mail_schedule WHERE id = ?").run(entry.id));
  }
  if (owner.current()) changed();
});

const tick = Effect.gen(function* () {
  if (!mailAvailable()) return;
  const due = yield* evaluate(() =>
    listSchedules()
      .filter((item) => item.state === "pending" && item.dueAt <= Date.now())
      .map((item) => ({ item, owner: mailboxSession(item.accountId) })),
  );
  for (const { item, owner } of due) {
    if (!owner.current() || !mailEnabled(item.accountId)) continue;
    if (item.onServer) {
      db().prepare("DELETE FROM mail_schedule WHERE id = ? AND state = 'pending'").run(item.id);
      changed();
      continue;
    }
    const account = yield* getAccount(item.accountId);
    if (!owner.current() || !mailEnabled(item.accountId)) continue;
    if (!account) {
      removeAccountSchedules(item.accountId);
      continue;
    }
    if (!listSchedules().some((s) => s.id === item.id && s.state === "pending")) continue;
    const { entry } = claim(item.id);
    // A remote server may already have accepted the send. Keep it for review.
    yield* runSchedule(entry, owner).pipe(
      Effect.catch((error) =>
        evaluate(() => {
          if (owner.current()) failed(entry.id, error);
        }),
      ),
      Effect.uninterruptible,
    );
  }
});

export const processDue = Effect.suspend(() =>
  tick.pipe(lock().withPermitsIfAvailable(1), Effect.asVoid),
);

export function recoverSchedules() {
  db()
    .prepare("UPDATE mail_schedule SET state = 'failed', error = ? WHERE state = 'running'")
    .run(
      "Interrupted while processing. Check Sent before restoring a scheduled message to Drafts.",
    );
}

export const startMailSchedule = Effect.gen(function* () {
  const resume = yield* FiberSet.makeRuntime();
  yield* subscribe(() =>
    platform().onResume(() => {
      resume(supervised("Mail.resume", processDue));
    }),
  );
  yield* Effect.forkScoped(periodic("Mail.schedule", 15_000, processDue));
});
