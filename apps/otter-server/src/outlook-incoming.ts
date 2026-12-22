import * as Effect from "effect/Effect";
import { attempt } from "@otter/shared/effects";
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
import { type Json, json, MissingResource } from "./notification-http.ts";

const OUTLOOK_CHANGES = "created,updated";
const MESSAGE_PAGES = 5;
const NEVER_ALERTING_FOLDERS = ["sentitems", "drafts", "junkemail", "deleteditems"];

type Graph = (path: string, options?: RequestInit) => Promise<Json>;

type Message = {
  id: string;
  parentFolderId: string;
  isRead: boolean;
  isDraft: boolean;
  receivedDateTime: string;
};

type Folders = { inbox: string; neverAlerting: Set<string> };

const isUnread = (message: Omit<Message, "receivedDateTime">, { neverAlerting }: Folders) =>
  !message.isRead && !message.isDraft && !neverAlerting.has(message.parentFolderId);

export async function outlookCheck(
  env: Env,
  row: Connection,
  previous?: MailCursor,
  alerted: Alert[] = [],
): Promise<CheckResult> {
  const token = await accessToken(env, row);
  const root = `${env.MICROSOFT_GRAPH_URL ?? "https://graph.microsoft.com"}/v1.0`;
  const graph: Graph = (path, options) => json(root + path, token, options);
  const cursor: MailCursor =
    previous?.provider === "outlook"
      ? { ...previous }
      : { provider: "outlook", since: new Date().toISOString(), seen: [] };
  const isLapsing = (cursor.watchedUntil ?? 0) < Date.now() + 86_400_000;
  if (isLapsing || cursor.subscriptionChanges !== OUTLOOK_CHANGES)
    await renewWatch(row, cursor, () => subscribe(graph, env, row, cursor));
  if (!previous?.since) return { cursor, messages: [] };

  const folders = await alertFolders(root, token);
  const news = await newMail(root, token, cursor, folders);
  const gone = await cleared(
    alerted,
    (since) => unreadSince(graph, since, folders),
    (id) => stillUnread(graph, id, folders),
  );
  return { cursor: { ...cursor, ...news.cursor }, messages: news.messages, cleared: gone };
}

async function subscribe(graph: Graph, env: Env, row: Connection, cursor: MailCursor) {
  const expirationDateTime = new Date(Date.now() + 70 * 3_600_000).toISOString();
  await deleteSubscriptionWithoutReads(graph, cursor);
  const subscription =
    (await extendSubscription(graph, cursor, expirationDateTime)) ??
    (await graph("/subscriptions", {
      method: "POST",
      body: JSON.stringify({
        changeType: OUTLOOK_CHANGES,
        resource: "me/messages",
        notificationUrl: outlook.notificationUrl(env, row.email),
        clientState: await outlook.clientState(env, row.email),
        expirationDateTime,
      }),
    }));
  cursor.subscriptionId = String(subscription.id);
  cursor.subscriptionChanges = OUTLOOK_CHANGES;
  cursor.watchedUntil = Date.parse(expirationDateTime);
}

const subscriptionPath = (id: string) => `/subscriptions/${encodeURIComponent(id)}`;

async function deleteSubscriptionWithoutReads(graph: Graph, cursor: MailCursor) {
  if (!cursor.subscriptionId || cursor.subscriptionChanges === OUTLOOK_CHANGES) return;
  await graph(subscriptionPath(cursor.subscriptionId), { method: "DELETE" }).catch(() => {});
  cursor.subscriptionId = undefined;
}

async function extendSubscription(
  graph: Graph,
  { subscriptionId }: MailCursor,
  expirationDateTime: string,
): Promise<Json | undefined> {
  if (!subscriptionId) return undefined;
  try {
    const body = JSON.stringify({ expirationDateTime });
    return await graph(subscriptionPath(subscriptionId), { method: "PATCH", body });
  } catch (error) {
    if (error instanceof MissingResource) return undefined;
    throw error;
  }
}

async function alertFolders(root: string, token: string): Promise<Folders> {
  const [inbox, ...others] = await folderIds(["inbox", ...NEVER_ALERTING_FOLDERS], root, token);
  return {
    inbox: String(inbox!.id),
    neverAlerting: new Set(others.map((folder) => String(folder.id))),
  };
}

function nextPage(result: Json, root: string): string | undefined {
  const next = result["@odata.nextLink"];
  if (typeof next !== "string" || !next) return undefined;
  const { origin, pathname } = new URL(next);
  const mayReceiveToken = origin === new URL(root).origin && pathname.startsWith("/v1.0/");
  if (!mayReceiveToken) throw new NotificationFailure(false);
  return next;
}

async function newMail(root: string, token: string, cursor: MailCursor, folders: Folders) {
  const seen = new Set(cursor.seen ?? []);
  const messages: IncomingMessage[] = [];
  let newest = cursor.since!;
  const params = new URLSearchParams({
    $filter: `receivedDateTime ge ${cursor.since}`,
    $orderby: "receivedDateTime asc",
    $select: "id,parentFolderId,isRead,isDraft,receivedDateTime",
    $top: "100",
  });
  let url: string | undefined = root + "/me/messages?" + params;
  for (let page = 0; page < MESSAGE_PAGES; page++) {
    const result = await json(url, token);
    for (const message of (result.value ?? []) as Message[]) {
      if (message.receivedDateTime > newest) newest = message.receivedDateTime;
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      if (isUnread(message, folders))
        messages.push({ messageId: message.id, inbox: message.parentFolderId === folders.inbox });
    }
    url = nextPage(result, root);
    if (!url) return { messages, cursor: { since: newest, seen: [...seen].slice(-500) } };
  }
  throw new NotificationFailure(false);
}

const UNREAD_FIELDS = "id,parentFolderId,isDraft,isRead";

async function unreadSince(graph: Graph, since: number, folders: Folders) {
  const params = new URLSearchParams({
    $filter: `isRead eq false and receivedDateTime ge ${new Date(since).toISOString()}`,
    $select: UNREAD_FIELDS,
    $top: "500",
  });
  const result = await graph("/me/messages?" + params);
  const unread = ((result.value ?? []) as Message[]).filter((m) => isUnread(m, folders));
  return { ids: new Set(unread.map((m) => m.id)), complete: !result["@odata.nextLink"] };
}

async function stillUnread(graph: Graph, id: string, folders: Folders): Promise<boolean> {
  try {
    const message = await graph(`/me/messages/${encodeURIComponent(id)}?$select=${UNREAD_FIELDS}`);
    return isUnread(message as unknown as Message, folders);
  } catch (error) {
    if (error instanceof MissingResource) return false;
    throw error;
  }
}

export async function outlookEligible(
  env: Env,
  row: Connection,
  message: IncomingMessage,
  mode: "inbox" | "all",
): Promise<boolean> {
  const token = await accessToken(env, row);
  const root = `${env.MICROSOFT_GRAPH_URL ?? "https://graph.microsoft.com"}/v1.0`;
  try {
    const current = await json(
      `${root}/me/messages/${encodeURIComponent(message.messageId)}?$select=id,isRead,isDraft,parentFolderId`,
      token,
    );
    if (current.isRead !== false || current.isDraft !== false) return false;
    const names = mode === "inbox" ? ["inbox"] : NEVER_ALERTING_FOLDERS;
    const folders = await folderIds(names, root, token);
    const member = folders.some((folder) => folder.id === current.parentFolderId);
    return mode === "inbox" ? member : !member;
  } catch (error) {
    if (error instanceof MissingResource) return false;
    throw error;
  }
}
function folderIds(names: string[], root: string, token: string) {
  return Effect.runPromise(
    Effect.forEach(
      names,
      (name) => attempt(() => json(`${root}/me/mailFolders/${name}?$select=id`, token)),
      { concurrency: 4 },
    ),
  );
}
