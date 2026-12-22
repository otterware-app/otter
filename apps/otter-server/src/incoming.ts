import * as Effect from "effect/Effect";
import { attempt } from "@otter/shared/effects";
import * as Sentry from "@sentry/cloudflare";
import type { MailProviderKind } from "@otter/contracts/mail";
import { NotificationFailure, type Connection } from "./notification-connections.ts";
import { log } from "./log.ts";

export type IncomingMessage = {
  messageId: string;
  inbox: boolean;
  folder?: string;
  uidValidity?: number;
};

export type MailCursor = {
  provider: MailProviderKind;
  historyId?: string;
  watchedUntil?: number;
  subscriptionId?: string;
  /** What the Graph subscription reports: a lone "created" from before it reported reads too. */
  subscriptionChanges?: string;
  since?: string;
  seen?: string[];
  folders?: Record<string, { uidValidity: number; uidNext: number; checkedAt: number }>;
  folderOffset?: number;
};

/** The messages iPhones alerted about, by when: those a check finds read or deleted are `cleared`. */
export type Alert = { id: string; at: number };

export type CheckResult = { cursor: MailCursor; messages: IncomingMessage[]; cleared?: string[] };

/**
 * The alerted messages no longer unread. `unread` is one page of the mailbox's unread mail since
 * the oldest alert (a day early, for mail dated before it arrived); an alerted message missing
 * from a page that isn't all of it is asked after on its own, ten a check. Best effort: a failure
 * clears nothing, and never holds up new mail.
 */
export const cleared = Effect.fnUntraced(function* (
  alerted: Alert[],
  unread: (since: number) => Effect.Effect<{ ids: Set<string>; complete: boolean }, Error>,
  stillUnread: (id: string) => Effect.Effect<boolean, Error>,
): Effect.fn.Return<string[]> {
  if (!alerted.length) return [];
  return yield* Effect.gen(function* () {
    const { ids, complete } = yield* unread(
      Math.min(...alerted.map((alert) => alert.at)) - 86_400_000,
    );
    const missing = alerted.filter((alert) => !ids.has(alert.id)).map((alert) => alert.id);
    if (complete) return missing;
    const gone: string[] = [];
    // Ten at random, so the same unread ones can't keep a read one from ever being asked after.
    const asked = missing.sort(() => Math.random() - 0.5).slice(0, 10);
    for (const id of asked) if (!(yield* stillUnread(id))) gone.push(id);
    return gone;
  }).pipe(Effect.orElseSucceed(() => []));
});
/** Gmail's watch or Graph's subscription, made again before it lapses; a lapsed one means no push. */
export const renewWatch = Effect.fnUntraced(function* (
  row: Connection,
  cursor: MailCursor,
  renew: () => Effect.Effect<void, Error>,
) {
  const fields = { provider: row.provider, userId: row.user_id, email: row.email };
  const watch: Effect.Effect<void, Error | NotificationFailure> = attempt((signal) =>
    Sentry.startSpan(
      { name: "watch.renew", op: "watch.renew", attributes: { provider: row.provider } },
      () => Effect.runPromise(renew(), { signal }),
    ),
  );
  yield* watch.pipe(
    Effect.catchTag(
      "NotificationFailure",
      (error) => failed(error, error),
      (error) => failed(error),
    ),
  );
  function failed(error: Error, failure?: NotificationFailure) {
    log(
      "watch.failed",
      { ...fields, reason: failure?.reason ?? "unexpected", detail: failure?.detail },
      "warn",
    );
    // Revoked or missing consent is the user's to fix; the app asks them to reauthorize.
    if (!failure?.reauthorize)
      Sentry.captureException(error, {
        tags: { provider: row.provider, reason: failure?.reason ?? "unexpected" },
        extra: { detail: failure?.detail },
        user: { id: row.user_id, email: row.email },
      });
    return Effect.fail(error);
  }
  log("watch.renewed", { ...fields, until: cursor.watchedUntil });
});
