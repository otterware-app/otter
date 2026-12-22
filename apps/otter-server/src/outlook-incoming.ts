import type { D1Client } from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/shared/effects";
import * as S from "effect/Schema";
import { accessToken, NotificationFailure, type Connection } from "./notification-connections.ts";
import * as outlook from "./outlook.ts";
import type { Env } from "./env.ts";
import {
  type MailCursor,
  type Alert,
  type CheckResult,
  renewWatch,
  type IncomingMessage,
  cleared,
} from "./incoming.ts";
import { type ReadFailure, json } from "./notification-http.ts";

const OUTLOOK_CHANGES = "created,updated";
const MESSAGE_PAGES = 5;
const NEVER_ALERTING_FOLDERS = ["sentitems", "drafts", "junkemail", "deleteditems"];

type Graph = <A>(
  read: (value: unknown) => Effect.Effect<A, S.SchemaError>,
  path: string,
  options?: RequestInit,
) => Effect.Effect<A, ReadFailure>;
const id = S.Struct({ id: S.String });
const messageSchema = S.Struct({
  ...id.fields,
  parentFolderId: S.String,
  isRead: S.optional(S.NullOr(S.Boolean)),
  isDraft: S.optional(S.NullOr(S.Boolean)),
  receivedDateTime: S.optional(S.NullOr(S.String)),
});
type Message = typeof messageSchema.Type;
const readMessage = S.decodeUnknownEffect(messageSchema);
const messages = S.Struct({
  value: S.optional(S.NullOr(S.Array(messageSchema))),
  "@odata.nextLink": S.optional(S.NullOr(S.String)),
});
const readEmpty = S.decodeUnknownEffect(S.Unknown);
const readId = S.decodeUnknownEffect(id);
const readMessages = S.decodeUnknownEffect(messages);
type Folders = { inbox: string; neverAlerting: Set<string> };

const isUnread = (message: Omit<Message, "receivedDateTime">, { neverAlerting }: Folders) =>
  !message.isRead && !message.isDraft && !neverAlerting.has(message.parentFolderId);

export const outlookCheck = Effect.fnUntraced(function* (
  env: Env,
  row: Connection,
  previous?: MailCursor,
  alerted: Alert[] = [],
): Effect.fn.Return<CheckResult, ReadFailure, D1Client> {
  const token = yield* accessToken(env, row);
  const root = `${env.MICROSOFT_GRAPH_URL ?? "https://graph.microsoft.com"}/v1.0`;
  const graph: Graph = (schema, path, options) => json(schema, root + path, token, options);
  const cursor: MailCursor =
    previous?.provider === "outlook"
      ? { ...previous }
      : { provider: "outlook", since: new Date().toISOString(), seen: [] };
  const isLapsing = (cursor.watchedUntil ?? 0) < Date.now() + 86_400_000;
  if (isLapsing || cursor.subscriptionChanges !== OUTLOOK_CHANGES)
    yield* renewWatch(row, cursor, () => subscribe(graph, env, row, cursor));
  if (!previous?.since) return { cursor, messages: [] };

  const folders = yield* alertFolders(root, token);
  const news = yield* newMail(root, token, cursor, folders);
  const gone = yield* cleared(
    alerted,
    (since) => unreadSince(graph, since, folders),
    (id) => stillUnread(graph, id, folders),
  );
  return { cursor: { ...cursor, ...news.cursor }, messages: news.messages, cleared: gone };
});

const subscribe = Effect.fnUntraced(function* (
  graph: Graph,
  env: Env,
  row: Connection,
  cursor: MailCursor,
) {
  const expirationDateTime = new Date(Date.now() + 70 * 3_600_000).toISOString();
  yield* deleteSubscriptionWithoutReads(graph, cursor);
  const subscription =
    (yield* extendSubscription(graph, cursor, expirationDateTime)) ??
    (yield* graph(readId, "/subscriptions", {
      method: "POST",
      body: JSON.stringify({
        changeType: OUTLOOK_CHANGES,
        resource: "me/messages",
        notificationUrl: outlook.notificationUrl(env, row.email),
        clientState: yield* outlook.clientState(env, row.email),
        expirationDateTime,
      }),
    }));
  cursor.subscriptionId = String(subscription.id);
  cursor.subscriptionChanges = OUTLOOK_CHANGES;
  cursor.watchedUntil = Date.parse(expirationDateTime);
});

const subscriptionPath = (id: string) => `/subscriptions/${encodeURIComponent(id)}`;

const deleteSubscriptionWithoutReads = Effect.fnUntraced(function* (
  graph: Graph,
  cursor: MailCursor,
) {
  if (!cursor.subscriptionId || cursor.subscriptionChanges === OUTLOOK_CHANGES) return;
  yield* graph(readEmpty, subscriptionPath(cursor.subscriptionId), { method: "DELETE" }).pipe(
    Effect.ignore,
  );
  cursor.subscriptionId = undefined;
});

const extendSubscription = Effect.fnUntraced(function* (
  graph: Graph,
  { subscriptionId }: MailCursor,
  expirationDateTime: string,
): Effect.fn.Return<typeof id.Type | undefined, Error> {
  if (!subscriptionId) return undefined;
  const body = JSON.stringify({ expirationDateTime });
  return yield* graph(readId, subscriptionPath(subscriptionId), { method: "PATCH", body }).pipe(
    Effect.catchTag("MissingResource", () => Effect.succeed(undefined)),
  );
});
const alertFolders = Effect.fnUntraced(function* (
  root: string,
  token: string,
): Effect.fn.Return<Folders, Error> {
  const [inbox, ...others] = yield* folderIds(["inbox", ...NEVER_ALERTING_FOLDERS], root, token);
  return {
    inbox: String(inbox!.id),
    neverAlerting: new Set(others.map((folder) => String(folder.id))),
  };
});

function nextPage(result: typeof messages.Type, root: string): string | undefined {
  const next = result["@odata.nextLink"];
  if (typeof next !== "string" || !next) return undefined;
  const { origin, pathname } = new URL(next);
  const mayReceiveToken = origin === new URL(root).origin && pathname.startsWith("/v1.0/");
  if (!mayReceiveToken) throw new NotificationFailure(false);
  return next;
}

const newMail = Effect.fnUntraced(function* (
  root: string,
  token: string,
  cursor: MailCursor,
  folders: Folders,
) {
  const seen = new Set(cursor.seen ?? []);
  const arrivals: IncomingMessage[] = [];
  let newest = cursor.since!;
  const params = new URLSearchParams({
    $filter: `receivedDateTime ge ${cursor.since}`,
    $orderby: "receivedDateTime asc",
    $select: "id,parentFolderId,isRead,isDraft,receivedDateTime",
    $top: "100",
  });
  let url: string | undefined = root + "/me/messages?" + params;
  for (let page = 0; page < MESSAGE_PAGES; page++) {
    const result: typeof messages.Type = yield* json(readMessages, url, token);
    for (const message of result.value ?? []) {
      if (message.receivedDateTime && message.receivedDateTime > newest)
        newest = message.receivedDateTime;
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      if (isUnread(message, folders))
        arrivals.push({ messageId: message.id, inbox: message.parentFolderId === folders.inbox });
    }
    url = yield* evaluate(() => nextPage(result, root));
    if (!url) return { messages: arrivals, cursor: { since: newest, seen: [...seen].slice(-500) } };
  }
  return yield* Effect.fail(new NotificationFailure(false));
});

const UNREAD_FIELDS = "id,parentFolderId,isDraft,isRead";

const unreadSince = Effect.fnUntraced(function* (graph: Graph, since: number, folders: Folders) {
  const params = new URLSearchParams({
    $filter: `isRead eq false and receivedDateTime ge ${new Date(since).toISOString()}`,
    $select: UNREAD_FIELDS,
    $top: "500",
  });
  const result = yield* graph(readMessages, "/me/messages?" + params);
  const unread = (result.value ?? []).filter((m) => isUnread(m, folders));
  return { ids: new Set(unread.map((m) => m.id)), complete: !result["@odata.nextLink"] };
});

const stillUnread = Effect.fnUntraced(function* (
  graph: Graph,
  id: string,
  folders: Folders,
): Effect.fn.Return<boolean, ReadFailure> {
  return yield* graph(
    readMessage,
    `/me/messages/${encodeURIComponent(id)}?$select=${UNREAD_FIELDS}`,
  ).pipe(
    Effect.map((m) => isUnread(m, folders)),
    Effect.catchTag("MissingResource", () => Effect.succeed(false)),
  );
});
export const outlookEligible = Effect.fnUntraced(function* (
  env: Env,
  row: Connection,
  message: IncomingMessage,
  mode: "inbox" | "all",
): Effect.fn.Return<boolean, ReadFailure, D1Client> {
  const token = yield* accessToken(env, row);
  const root = `${env.MICROSOFT_GRAPH_URL ?? "https://graph.microsoft.com"}/v1.0`;
  return yield* Effect.gen(function* () {
    const current = yield* json(
      readMessage,
      `${root}/me/messages/${encodeURIComponent(message.messageId)}?$select=id,isRead,isDraft,parentFolderId`,
      token,
    );
    if (current.isRead !== false || current.isDraft !== false) return false;
    const names = mode === "inbox" ? ["inbox"] : NEVER_ALERTING_FOLDERS;
    const folders = yield* folderIds(names, root, token);
    const member = folders.some((folder) => folder.id === current.parentFolderId);
    return mode === "inbox" ? member : !member;
  }).pipe(Effect.catchTag("MissingResource", () => Effect.succeed(false)));
});
function folderIds(names: string[], root: string, token: string) {
  return Effect.forEach(
    names,
    (name) => json(readId, `${root}/me/mailFolders/${name}?$select=id`, token),
    { concurrency: 4 },
  );
}
