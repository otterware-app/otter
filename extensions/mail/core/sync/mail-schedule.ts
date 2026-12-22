import { undisturbed } from "@otter/runtime/sql-client";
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

import { getDb, atomic } from "../storage/database.ts";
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

const mirror = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  add: string[],
  remove: string[],
) {
  const prior = yield* store.getMessageLabelIds(accountId, messageId);
  if (!prior) return;
  const archiveFolder = (yield* evaluate(() => capabilitiesOf(accountId)))?.archiveFolder;
  const landed = landLabelChange(prior, add, remove, { archiveFolder });
  yield* store.applyLabelChange(accountId, messageId, landed.add, landed.remove);
}, undisturbed);

const changed = Effect.fnUntraced(function* () {
  broadcast("gmail:schedule-changed");
  broadcast("gmail:mail-changed");
  yield* updateDockBadge();
});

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
const readSnoozed = S.decodeUnknownEffect(
  S.Array(S.Struct({ payload: S.NullOr(S.fromJsonString(snoozed)) })),
);

const RECONNECT_ORIGINAL = "Reconnect the original mailbox to recover this item.";

export const markMailboxSchedulesForReview = Effect.fnUntraced(function* (
  accountId: string,
  previous: ImapSettings,
) {
  // Keep the first owner through successive switches, including interrupted restores.
  const updated = yield* atomic(
    Effect.gen(function* () {
      const sql = yield* getDb;
      const marked = yield* sql`INSERT INTO mail_schedule_origins (id, mailboxKey)
        SELECT id, ${imapMailboxKey(previous)} FROM mail_schedule WHERE accountId = ${accountId}
        ON CONFLICT(id) DO NOTHING RETURNING 1`;
      const paused =
        yield* sql`UPDATE mail_schedule SET state = 'failed', error = 'Mailbox settings changed.'
        WHERE accountId = ${accountId} AND state != 'failed' RETURNING 1`;
      return marked.length || paused.length;
    }),
  );
  if (!updated) return;
  broadcast("gmail:schedule-changed");
  broadcast("gmail:schedule-failed");
}, undisturbed);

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
const readMail = S.decodeUnknownEffect(S.Struct({ payload: S.fromJsonString(scheduledMail) }));
const readHeld = S.decodeUnknownEffect(
  S.Struct({ payload: S.fromJsonString(scheduledMail), serverId: S.NullOr(S.String) }),
);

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

const schedules = Effect.fnUntraced(function* () {
  const sql = yield* getDb;
  const rows =
    yield* sql`SELECT id, accountId, kind, dueAt, state, subject, threadId, error, serverId,
              mailboxKey AS originalMailbox
         FROM mail_schedule LEFT JOIN mail_schedule_origins USING (id)
        ORDER BY dueAt`;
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
});

export const listSchedules = Effect.fnUntraced(function* () {
  return (yield* schedules()).map(({ entry }) => entry);
});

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
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      const sql = yield* getDb;
      yield* sql`INSERT INTO mail_schedule (id,accountId,kind,dueAt,state,subject,threadId,payload,serverId)
        VALUES (${crypto.randomUUID()}, ${accountId}, 'send', ${dueAt}, 'pending', ${mail.subject}, ${mail.threadId ?? null}, ${JSON.stringify(mail)}, ${held ? held.messageId : null})`;
    }),
  ).pipe(Effect.mapError((error) => (held ? new ScheduledOnServer(held.messageId, error) : error)));
  yield* changed();
  return !!held;
});

/** A send that may have gone out stays here for review, beside its draft (never a second one). */
export const holdForReview = Effect.fnUntraced(function* (
  accountId: string,
  mail: OutgoingMail,
  draftId?: string,
  serverId?: string,
) {
  const sql = yield* getDb;
  yield* sql`INSERT INTO mail_schedule (id,accountId,kind,dueAt,state,subject,threadId,payload,error,serverId)
      VALUES (${crypto.randomUUID()}, ${accountId}, 'send', ${Date.now()}, 'failed', ${mail.subject}, ${mail.threadId ?? null}, ${JSON.stringify({ ...mail, draftId })}, ${new SendUncertain().message}, ${serverId ?? null})`;
  yield* changed();
}, undisturbed);

const failed = Effect.fnUntraced(function* (id: string, error: unknown) {
  const sql = yield* getDb;
  yield* sql`UPDATE mail_schedule SET state = 'failed', error = ${error instanceof Error ? error.message : String(error)} WHERE id = ${id}`;
  yield* changed();
  broadcast("gmail:schedule-failed");
}, undisturbed);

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
  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      const id = yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(owner.assertActive);
          return yield* startSnooze(accountId, threadId, dueAt);
        }),
      );
      const archive = Effect.gen(function* () {
        yield* evaluate(owner.assertActive);
        yield* (yield* evaluate(() => providerFor(accountId))).modifyThread(accountId, threadId, {
          removeLabelIds: ["INBOX"],
        });
        yield* undisturbed(
          Effect.gen(function* () {
            yield* evaluate(owner.assertActive);
            for (const m of yield* store.getThreadMessages(accountId, threadId))
              yield* mirror(accountId, m.id, [], ["INBOX"]);
            const sql = yield* getDb;
            yield* sql`UPDATE mail_schedule SET state = 'pending' WHERE id = ${id}`;
            yield* changed();
          }),
        );
      });
      // Stopping halfway would leave it "running".
      yield* archive.pipe(
        Effect.tapError((error) =>
          undisturbed(
            Effect.gen(function* () {
              if (owner.current()) yield* failed(id, error);
            }),
          ),
        ),
      );
    }),
  );
});

const startSnooze = Effect.fnUntraced(function* (
  accountId: string,
  threadId: string,
  dueAt: number,
) {
  if (
    (yield* listSchedules()).some(
      (s) => s.accountId === accountId && s.threadId === threadId && s.kind === "snooze",
    )
  ) {
    return yield* Effect.fail(
      new Error("This conversation is already snoozed. Manage it in Scheduled & snoozed."),
    );
  }
  const rows = yield* store.getThreadMessages(accountId, threadId);
  // What's in Trash or Junk isn't part of the conversation the inbox lists.
  const listed = rows.filter((m) => !m.labelIds.some((l) => l === "TRASH" || l === "SPAM"));
  if (!listed.some((m) => m.labelIds.includes("INBOX"))) {
    return yield* Effect.fail(new Error("Only conversations in the inbox can be snoozed."));
  }
  const id = crypto.randomUUID();
  const sql = yield* getDb;
  yield* sql`INSERT INTO mail_schedule (id,accountId,kind,dueAt,state,subject,threadId,payload)
      VALUES (${id}, ${accountId}, 'snooze', ${dueAt}, 'running', ${rows[0].subject}, ${threadId}, ${JSON.stringify(rows.filter((m) => m.labelIds.includes("INBOX")).map((m) => m.id))})`;
  yield* changed();
  return id;
}, undisturbed);

const wake = Effect.fnUntraced(function* (entry: MailSchedule, owner: MailboxSession) {
  const { accountId } = entry;
  const { provider, cached } = yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      return {
        provider: yield* evaluate(() => providerFor(accountId)),
        cached: yield* store.getThreadMessages(accountId, entry.threadId!),
      };
    }),
  );
  // Read current metadata so trash/deletions elsewhere are never resurrected.
  const fresh = yield* provider.getSummaries(
    accountId,
    cached.map((m) => m.id),
  );
  const inboxIds = yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      yield* store.upsertMessages(accountId, fresh);
      const sql = yield* getDb;
      const [row] = yield* readSnoozed(
        yield* sql`SELECT payload FROM mail_schedule WHERE id = ${entry.id}`,
      );
      return new Set(row?.payload ?? []);
    }),
  );
  for (const m of fresh) {
    if (m.labelIds.some((l) => ["TRASH", "SPAM", "DRAFT"].includes(l))) continue;
    if (m.labelIds.includes("SENT") && !inboxIds.has(m.id)) continue;
    yield* provider.modifyMessage(accountId, m.id, { addLabelIds: ["INBOX"] });
    yield* undisturbed(
      Effect.gen(function* () {
        yield* evaluate(owner.assertActive);
        yield* mirror(accountId, m.id, ["INBOX"], []);
      }),
    );
  }
});

const claim = Effect.fnUntraced(function* (id: string) {
  const item = (yield* schedules()).find((s) => s.entry.id === id);
  if (!item) return yield* Effect.fail(new Error("This item is no longer scheduled."));
  if (item.blocked) return yield* Effect.fail(new UserError(RECONNECT_ORIGINAL));
  const { entry } = item;
  yield* evaluate(() => {
    assertMailboxActive(entry.accountId);
    assertMailEnabled(entry.accountId);
  });
  const owner = mailboxSession(entry.accountId);
  const sql = yield* getDb;
  const claimed = yield* sql`UPDATE mail_schedule SET state = 'running', error = NULL
    WHERE id = ${id} AND state != 'running' RETURNING 1`;
  if (!claimed.length) {
    return yield* Effect.fail(new Error("This item is already being processed."));
  }
  return { entry, owner };
}, undisturbed);

/** Puts a send that was called off back in Drafts, unless its draft is still there. */
const restoreDraft = Effect.fnUntraced(function* (
  id: string,
  owner: MailboxSession,
  { draftId, ...mail }: OutgoingMail & { draftId?: string },
) {
  const { accountId } = owner;
  const provider = yield* evaluate(() => providerFor(accountId));
  const kept = draftId ? (yield* provider.getDraftVersion(accountId, draftId)) !== null : false;
  yield* evaluate(owner.assertActive);
  if (kept && draftId)
    return yield* undisturbed(
      Effect.andThen(evaluate(owner.assertActive), restoreDeliveryDraft(accountId, draftId)),
    );
  const draft = yield* provider.saveDraft(accountId, mail);
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      const sql = yield* getDb;
      yield* sql`DELETE FROM mail_schedule WHERE id = ${id}`;
    }),
  );
  const { messageId } = draft;
  if (!messageId) return;
  // The draft exists: if this fails, sync brings it into the cache.
  yield* provider.getSummaries(accountId, [messageId]).pipe(
    Effect.flatMap((rows) =>
      undisturbed(
        Effect.gen(function* () {
          if (!owner.current()) return;
          yield* store.upsertMessages(accountId, rows, { counted: true });
          yield* store.setDraftId(accountId, messageId, draft.draftId);
        }),
      ),
    ),
    Effect.ignore,
  );
});

const cancelSend = Effect.fnUntraced(function* (id: string, owner: MailboxSession) {
  const { accountId } = owner;
  const { mail, serverId } = yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      const sql = yield* getDb;
      const row = yield* readHeld(
        (yield* sql`SELECT payload, serverId FROM mail_schedule WHERE id = ${id}`)[0],
      );
      return {
        mail: row.payload,
        serverId: row.serverId,
      };
    }),
  );
  let outcome: ScheduleOutcome = "cancelled";
  if (serverId !== null) {
    outcome = yield* (yield* evaluate(() => providerFor(accountId))).cancelScheduledSend!(
      accountId,
      serverId,
    );
    yield* undisturbed(
      Effect.gen(function* () {
        yield* evaluate(owner.assertActive);
        const sql = yield* getDb;
        yield* sql`UPDATE mail_schedule SET serverId = NULL WHERE id = ${id}`;
      }),
    );
  }
  if (outcome === "cancelled") yield* restoreDraft(id, owner, mail);
  return outcome;
});

export const cancelSchedule = Effect.fn("Mail.cancelSchedule")(function* (id: string) {
  const { entry, owner } = yield* claim(id);
  yield* changed();
  const cancel = Effect.gen(function* () {
    yield* evaluate(owner.assertActive);
    const outcome =
      entry.kind === "send"
        ? yield* cancelSend(id, owner)
        : yield* Effect.as(wake(entry, owner), undefined);
    yield* undisturbed(
      Effect.gen(function* () {
        yield* evaluate(owner.assertActive);
        const sql = yield* getDb;
        yield* sql`DELETE FROM mail_schedule WHERE id = ${id}`;
        yield* changed();
      }),
    );
    return outcome;
  });
  // Once claimed, it ends cancelled or failed: stopping halfway would leave it "running".
  return yield* cancel.pipe(
    Effect.tapError((error) =>
      undisturbed(
        Effect.gen(function* () {
          if (owner.current()) yield* failed(id, error);
        }),
      ),
    ),
  );
}, Effect.uninterruptible);

export const removeAccountSchedules = Effect.fnUntraced(function* (
  accountId: string,
  notify = true,
) {
  const sql = yield* getDb;
  yield* sql`DELETE FROM mail_schedule WHERE accountId = ${accountId}`;
  if (notify) yield* changed();
}, undisturbed);

const lock = backendCache(() => Semaphore.makeUnsafe(1));

const runSchedule = Effect.fn("Mail.runSchedule")(function* (
  entry: MailSchedule,
  owner: MailboxSession,
) {
  if (!owner.current()) return;
  if (entry.kind === "send") {
    const { mail, provider } = yield* undisturbed(
      Effect.gen(function* () {
        yield* evaluate(owner.assertActive);
        const sql = yield* getDb;
        const row = yield* readMail(
          (yield* sql`SELECT payload FROM mail_schedule WHERE id = ${entry.id}`)[0],
        );
        return {
          mail: row.payload,
          provider: yield* evaluate(() => providerFor(entry.accountId)),
        };
      }),
    );
    const result = yield* sendNew(provider, entry.accountId, mail);
    if (!owner.current()) return;
    // Commit completion before best-effort cache work.
    yield* undisturbed(
      Effect.andThen(
        evaluate(owner.assertActive),
        Effect.flatMap(getDb, (sql) => sql`DELETE FROM mail_schedule WHERE id = ${entry.id}`),
      ),
    );
    yield* cacheSent(provider, owner, result.messageId);
  } else {
    yield* wake(entry, owner);
    if (!owner.current()) return;
    yield* undisturbed(
      Effect.andThen(
        evaluate(owner.assertActive),
        Effect.flatMap(getDb, (sql) => sql`DELETE FROM mail_schedule WHERE id = ${entry.id}`),
      ),
    );
  }
  if (owner.current()) yield* changed();
});

const tick = Effect.gen(function* () {
  if (!mailAvailable()) return;
  const due = yield* undisturbed(
    Effect.gen(function* () {
      return (yield* listSchedules())
        .filter((item) => item.state === "pending" && item.dueAt <= Date.now())
        .map((item) => ({ item, owner: mailboxSession(item.accountId) }));
    }),
  );
  for (const { item, owner } of due) {
    if (!owner.current() || !mailEnabled(item.accountId)) continue;
    if (item.onServer) {
      yield* undisturbed(
        Effect.gen(function* () {
          if (!owner.current() || !mailEnabled(item.accountId)) return;
          const sql = yield* getDb;
          yield* sql`DELETE FROM mail_schedule WHERE id = ${item.id} AND state = 'pending'`;
          yield* changed();
        }),
      );
      continue;
    }
    const account = yield* getAccount(item.accountId);
    if (!owner.current() || !mailEnabled(item.accountId)) continue;
    if (!account) {
      yield* undisturbed(
        Effect.suspend(() =>
          owner.current() && mailEnabled(item.accountId)
            ? removeAccountSchedules(item.accountId)
            : Effect.void,
        ),
      );
      continue;
    }
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const claimed = yield* undisturbed(
          Effect.gen(function* () {
            if (!owner.current() || !mailEnabled(item.accountId)) return;
            if (!(yield* listSchedules()).some((s) => s.id === item.id && s.state === "pending"))
              return;
            return yield* claim(item.id);
          }),
        );
        if (!claimed) return;
        yield* changed();
        const { entry } = claimed;
        // A remote server may already have accepted the send. Keep it for review.
        yield* runSchedule(entry, owner).pipe(
          Effect.catch((error) =>
            undisturbed(
              Effect.gen(function* () {
                if (owner.current()) yield* failed(entry.id, error);
              }),
            ),
          ),
        );
      }),
    );
  }
});

export const processDue = Effect.suspend(() =>
  tick.pipe(lock().withPermitsIfAvailable(1), Effect.asVoid),
);

export const recoverSchedules = Effect.fnUntraced(function* () {
  const sql = yield* getDb;
  yield* sql`UPDATE mail_schedule SET state = 'failed', error = ${"Interrupted while processing. Check Sent before restoring a scheduled message to Drafts."} WHERE state = 'running'`;
}, undisturbed);

export const startMailSchedule = Effect.gen(function* () {
  const resume = yield* FiberSet.makeRuntime();
  yield* subscribe(() =>
    platform().onResume(() => {
      resume(supervised("Mail.resume", processDue));
    }),
  );
  yield* Effect.forkScoped(periodic("Mail.schedule", 15_000, processDue));
});
