import type { D1Client } from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { accessToken, NotificationFailure, type Connection } from "./notification-connections.ts";
import type { Env } from "./env.ts";
import {
  type MailCursor,
  type Alert,
  type CheckResult,
  renewWatch,
  type IncomingMessage,
  cleared,
} from "./incoming.ts";
import { json, type ReadFailure, type MissingResource } from "./notification-http.ts";

const HISTORY_PAGES = 5;
const NEVER_ALERTING_LABELS = ["SENT", "DRAFT", "SPAM", "TRASH"];

type Gmail = <A>(
  read: (value: unknown) => Effect.Effect<A, S.SchemaError>,
  path: string,
  options?: RequestInit,
) => Effect.Effect<A, ReadFailure>;
const id = S.Struct({ id: S.String });
const numberText = S.Union([S.String, S.Finite]);
const profile = S.Struct({ historyId: numberText });
const history = S.Struct({
  ...profile.fields,
  history: S.optional(
    S.NullOr(
      S.Array(
        S.Struct({ messagesAdded: S.optional(S.NullOr(S.Array(S.Struct({ message: id })))) }),
      ),
    ),
  ),
  nextPageToken: S.optional(S.NullOr(S.String)),
});
const labels = S.Struct({ labelIds: S.optional(S.NullOr(S.Array(S.String))) });
const messages = S.Struct({
  messages: S.optional(S.NullOr(S.Array(id))),
  nextPageToken: S.optional(S.NullOr(S.String)),
});
const readWatch = S.decodeUnknownEffect(S.Struct({ expiration: numberText }));
const readMessages = S.decodeUnknownEffect(messages);
const readProfile = S.decodeUnknownEffect(profile);
const readLabels = S.decodeUnknownEffect(labels);
const readHistory = S.decodeUnknownEffect(history);
const gmailFor = Effect.fnUntraced(function* (
  env: Env,
  row: Connection,
): Effect.fn.Return<Gmail, Error, D1Client> {
  const token = yield* accessToken(env, row);
  const origin = env.NOTIFICATION_GOOGLE_API_ORIGIN ?? "https://gmail.googleapis.com";
  return (schema, path, options) =>
    json(schema, `${origin}/gmail/v1/users/me${path}`, token, options);
});

const currentHistoryId = Effect.fnUntraced(function* (gmail: Gmail) {
  return String((yield* gmail(readProfile, "/profile?fields=historyId")).historyId);
});

const labelsOf = Effect.fnUntraced(function* (gmail: Gmail, id: string) {
  return new Set(
    (yield* gmail(readLabels, `/messages/${id}?format=minimal&fields=id,labelIds`)).labelIds ?? [],
  );
});

const deservesAlert = (labels: Set<string>) =>
  labels.has("UNREAD") && !NEVER_ALERTING_LABELS.some((label) => labels.has(label));

const unlessMissing = <A, B>(read: Effect.Effect<A, Error | MissingResource>, missing: B) =>
  read.pipe(Effect.catchTag("MissingResource", () => Effect.succeed(missing)));
export const gmailCheck = Effect.fnUntraced(function* (
  env: Env,
  row: Connection,
  previous?: MailCursor,
  alerted: Alert[] = [],
): Effect.fn.Return<CheckResult, ReadFailure, D1Client> {
  const gmail = yield* gmailFor(env, row);
  const cursor: MailCursor =
    previous?.provider === "gmail" ? { ...previous } : { provider: "gmail" };
  cursor.historyId ||= yield* currentHistoryId(gmail);
  if ((cursor.watchedUntil ?? 0) < Date.now() + 86_400_000)
    yield* renewWatch(row, cursor, () => watch(gmail, env, cursor));
  if (!previous?.historyId) return { cursor, messages: [] };

  const history = yield* addedUnlessHistoryExpired(gmail, cursor.historyId);
  if (!history)
    return { cursor: { ...cursor, historyId: yield* currentHistoryId(gmail) }, messages: [] };
  return {
    cursor: { ...cursor, historyId: history.historyId },
    messages: yield* newMail(gmail, history.ids),
    cleared: yield* cleared(
      alerted,
      () => newestUnreadByLabel(gmail),
      (id) => unlessMissing(isUnread(gmail, id), false),
    ),
  };
});

const watch = Effect.fnUntraced(function* (gmail: Gmail, env: Env, cursor: MailCursor) {
  const topicName = env.NOTIFICATION_GOOGLE_PUSH_TOPIC || env.PUSH_TOPIC;
  const { expiration } = yield* gmail(readWatch, "/watch", {
    method: "POST",
    body: JSON.stringify({ topicName }),
  });
  cursor.watchedUntil = Number(expiration);
});

const addedUnlessHistoryExpired = Effect.fnUntraced(function* (
  gmail: Gmail,
  startHistoryId: string,
) {
  const ids = new Set<string>();
  let pageToken: string | undefined;
  for (let page = 0; page < HISTORY_PAGES; page++) {
    const params = new URLSearchParams({
      startHistoryId,
      historyTypes: "messageAdded",
      maxResults: "100",
      fields: "history/messagesAdded/message/id,historyId,nextPageToken",
      ...(pageToken ? { pageToken } : {}),
    });
    const result = yield* unlessMissing(gmail(readHistory, "/history?" + params), null);
    if (!result) return null;
    for (const { messagesAdded } of result.history ?? [])
      for (const { message } of messagesAdded ?? [])
        if (/^[a-f0-9]{1,32}$/i.test(message.id)) ids.add(message.id);
    pageToken = typeof result.nextPageToken === "string" ? result.nextPageToken : undefined;
    if (!pageToken) return { ids: [...ids], historyId: String(result.historyId) };
  }
  return yield* Effect.fail(new NotificationFailure(false));
});

const newMail = Effect.fnUntraced(function* (
  gmail: Gmail,
  ids: string[],
): Effect.fn.Return<IncomingMessage[], Error> {
  const read = (id: string) => unlessMissing(labelsOf(gmail, id), null);
  const candidates = ids.slice(-100);
  const labels = yield* Effect.forEach(candidates, read, { concurrency: 4 });
  return candidates.flatMap((messageId, i) => {
    const found = labels[i];
    return found && deservesAlert(found) ? [{ messageId, inbox: found.has("INBOX") }] : [];
  });
});

const newestUnreadByLabel = Effect.fnUntraced(function* (gmail: Gmail) {
  const params = new URLSearchParams({
    labelIds: "UNREAD",
    maxResults: "500",
    fields: "messages/id,nextPageToken",
  });
  const list = yield* gmail(readMessages, "/messages?" + params);
  const found = list.messages ?? [];
  return { ids: new Set(found.map((message) => message.id)), complete: !list.nextPageToken };
});

const isUnread = Effect.fnUntraced(function* (
  gmail: Gmail,
  id: string,
): Effect.fn.Return<boolean, ReadFailure> {
  const labels = yield* labelsOf(gmail, id);
  return labels.has("UNREAD") && !labels.has("TRASH") && !labels.has("SPAM");
});

export const gmailEligible = Effect.fnUntraced(function* (
  env: Env,
  row: Connection,
  message: IncomingMessage,
  mode: "inbox" | "all",
): Effect.fn.Return<boolean, ReadFailure, D1Client> {
  const gmail = yield* gmailFor(env, row);
  const labels = yield* unlessMissing(labelsOf(gmail, encodeURIComponent(message.messageId)), null);
  return labels !== null && deservesAlert(labels) && (mode === "all" || labels.has("INBOX"));
});
