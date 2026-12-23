import { databaseCause } from "./database.ts";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";

import { reportLog } from "@otter/shared/error-reports";
import { attempt } from "@otter/shared/effects";
import { retryingReset } from "./durable-objects.ts";
import type { Env } from "./env.ts";
import { log } from "./log.ts";
import { connection, NotificationFailure, type Connection } from "./notification-connections.ts";
import * as providers from "./notification-providers.ts";
import { devices } from "./push.ts";

type Arrival = providers.IncomingMessage &
  Pick<Connection, "generation" | "provider"> & { sequence: string };
type Hub = ReturnType<Env["USER_HUB"]["get"]>;

export const scheduleEarlier = Effect.fnUntraced(function* (
  storage: DurableObjectStorage,
  delay: number,
) {
  const due = Date.now() + delay;
  const alarm = yield* attempt(() => storage.getAlarm());
  if (!alarm || alarm > due) yield* attempt(() => storage.setAlarm(due));
});

// A cursor never advances without the arrivals needed to resume delivery after a restart.
function commit(storage: DurableObjectStorage, row: Connection, result: providers.CheckResult) {
  return storage.transaction(async (tx) => {
    let sequence = (await tx.get<number>("sequence")) ?? 0;
    for (const message of result.messages) {
      sequence = Math.max(sequence + 1, Date.now());
      await tx.put(`outbox:${sequence}`, {
        ...message,
        sequence: String(sequence),
        generation: row.generation,
        provider: row.provider,
      } satisfies Arrival);
    }
    await tx.put({ cursor: result.cursor, sequence });
  });
}

const drain = Effect.fn("Notifications.drain")(function* (
  storage: DurableObjectStorage,
  row: Connection,
  hub: Hub,
) {
  const outbox = yield* attempt(() => storage.list<Arrival>({ prefix: "outbox:" }));
  for (const [key, message] of outbox) {
    if (message.generation === row.generation) {
      yield* attempt(() =>
        hub.queueVerifiedPush(row.user_id, row.email, message.sequence, message),
      );
      yield* attempt(() => hub.publish({ type: "mail", email: row.email, historyId: "" }));
    }
    yield* attempt(() => storage.delete(key));
  }
});

const status = Effect.fnUntraced(function* (
  row: Connection,
  value: "ready" | "retry" | "reauthorize",
) {
  const sql = yield* D1Client;
  yield* sql`UPDATE notification_connections SET status=${value},updated_at=${Date.now()} WHERE user_id=${row.user_id} AND email=${row.email} AND generation=${row.generation}`;
});
function report(error: Error, row: Connection, stage: string, known?: NotificationFailure) {
  const userId = row.user_id;
  const { provider, email } = row;

  // Provider errors can contain credentials. Only the classified detail belongs in a log.
  log(
    "mail.check_failed",
    {
      provider,
      userId,
      email,
      stage,
      reason: known?.reason ?? "unexpected",
      detail: known?.detail,
      category: !known ? "unexpected" : known.reauthorize ? "authorization" : "temporary",
    },
    "warn",
  );
  reportLog(known ? "warn" : "error", "mail", "Mailbox check failed", {
    error: databaseCause(error),
    tags: { provider, stage, reason: known?.reason ?? "unexpected" },
  });
}

export const checkMailbox = Effect.fn("Notifications.checkMailbox")(function* (
  env: Env,
  storage: DurableObjectStorage,
  background: boolean,
) {
  const identity = yield* attempt(() => storage.get<{ userId: string; email: string }>("identity"));
  if (!identity) return;
  const { userId, email } = identity;
  const row = yield* connection(userId, email);
  if (!row) {
    yield* attempt(() => storage.deleteAll());
    yield* attempt(() => storage.deleteAlarm());
    return;
  }
  if (background && row.status === "reauthorize") return;
  const id = env.USER_HUB.idFromName(userId);
  const { hub, modes } = yield* retryingReset(
    () => env.USER_HUB.get(id),
    async (hub) => ({ hub, modes: await hub.notificationModes(userId) }),
    { retryStorageStartup: true },
  );
  const phones = yield* devices(userId, email, modes);
  if (background && !phones.length) return;
  const current = connection(userId, email).pipe(
    Effect.map((latest) => latest?.generation === row.generation),
  );
  let stage = "enqueue";
  const cycle: Effect.Effect<void, Error | NotificationFailure, D1Client> = Effect.gen(
    function* () {
      if (background) yield* drain(storage, row, hub);
      stage = "provider-read";
      const cursor = yield* attempt(() => storage.get<providers.MailCursor>("cursor"));
      const alerted = row.provider === "imap" ? [] : yield* attempt(() => hub.mailAlerts(email));
      const read = () => {
        switch (row.provider) {
          case "gmail":
            return providers.gmailCheck(env, row, cursor, alerted);
          case "outlook":
            return providers.outlookCheck(env, row, cursor, alerted);
          case "imap":
            return providers.imapCheck(
              env,
              row,
              cursor,
              phones.some((d) => d.notification_mode === "all"),
              background,
            );
        }
      };
      const result = yield* read();
      if (!(yield* current)) return;
      stage = "commit";
      if (result.messages.length)
        log("mail.arrived", {
          provider: row.provider,
          userId,
          email,
          messages: result.messages.length,
        });
      yield* attempt(() => commit(storage, row, result));
      yield* status(row, "ready");
      stage = "enqueue";
      if (result.messages.length) yield* drain(storage, row, hub);
      if (result.cleared?.length) {
        stage = "clear";
        const cleared = result.cleared;
        log("mail.cleared", { provider: row.provider, userId, email, messages: cleared.length });
        yield* attempt(() => hub.clearMail(userId, email, cleared));
      }
      yield* attempt(() => storage.delete("failures"));
    },
  );
  const failure = yield* cycle.pipe(
    Effect.catchTag(
      "NotificationFailure",
      (error) => Effect.succeed({ error, known: error }),
      (error) => Effect.succeed({ error, known: undefined }),
    ),
  );
  if (!(yield* current)) return;
  let delay = row.provider === "imap" ? 2000 : 300_000;
  if (failure) {
    report(failure.error, row, stage, failure.known);
    if (failure.known?.reauthorize) {
      yield* status(row, "reauthorize");
      yield* attempt(() => storage.deleteAlarm());
      return;
    }
    yield* status(row, "retry");
    const count = ((yield* attempt(() => storage.get<number>("failures"))) ?? 0) + 1;
    yield* attempt(() => storage.put("failures", count));
    delay = Math.min(300_000, 10_000 * 2 ** Math.min(count, 5));
  }
  yield* scheduleEarlier(storage, delay);
});
