import * as Effect from "effect/Effect";
import { attempt } from "@otter/shared/effects";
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
import { json, type Json, MissingResource } from "./notification-http.ts";

const HISTORY_PAGES = 5;
const NEVER_ALERTING_LABELS = ["SENT", "DRAFT", "SPAM", "TRASH"];

type Gmail = (path: string, options?: RequestInit) => Promise<Json>;

async function gmailFor(env: Env, row: Connection): Promise<Gmail> {
  const token = await accessToken(env, row);
  const origin = env.NOTIFICATION_GOOGLE_API_ORIGIN ?? "https://gmail.googleapis.com";
  return (path, options) => json(`${origin}/gmail/v1/users/me${path}`, token, options);
}

const currentHistoryId = async (gmail: Gmail) =>
  String((await gmail("/profile?fields=historyId")).historyId);

const labelsOf = async (gmail: Gmail, id: string) =>
  new Set(
    ((await gmail(`/messages/${id}?format=minimal&fields=id,labelIds`)).labelIds as string[]) ?? [],
  );

const deservesAlert = (labels: Set<string>) =>
  labels.has("UNREAD") && !NEVER_ALERTING_LABELS.some((label) => labels.has(label));

async function unlessMissing<A, B>(read: Promise<A>, missing: B): Promise<A | B> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof MissingResource) return missing;
    throw error;
  }
}

export async function gmailCheck(
  env: Env,
  row: Connection,
  previous?: MailCursor,
  alerted: Alert[] = [],
): Promise<CheckResult> {
  const gmail = await gmailFor(env, row);
  const cursor: MailCursor =
    previous?.provider === "gmail" ? { ...previous } : { provider: "gmail" };
  cursor.historyId ||= await currentHistoryId(gmail);
  if ((cursor.watchedUntil ?? 0) < Date.now() + 86_400_000)
    await renewWatch(row, cursor, () => watch(gmail, env, cursor));
  if (!previous?.historyId) return { cursor, messages: [] };

  const history = await addedUnlessHistoryExpired(gmail, cursor.historyId);
  if (!history)
    return { cursor: { ...cursor, historyId: await currentHistoryId(gmail) }, messages: [] };
  return {
    cursor: { ...cursor, historyId: history.historyId },
    messages: await newMail(gmail, history.ids),
    cleared: await cleared(
      alerted,
      () => newestUnreadByLabel(gmail),
      (id) => unlessMissing(isUnread(gmail, id), false),
    ),
  };
}

async function watch(gmail: Gmail, env: Env, cursor: MailCursor) {
  const topicName = env.NOTIFICATION_GOOGLE_PUSH_TOPIC || env.PUSH_TOPIC;
  const { expiration } = await gmail("/watch", {
    method: "POST",
    body: JSON.stringify({ topicName }),
  });
  cursor.watchedUntil = Number(expiration);
}

type History = { messagesAdded?: { message: { id: string } }[] | null }[];

async function addedUnlessHistoryExpired(gmail: Gmail, startHistoryId: string) {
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
    const result = await unlessMissing(gmail("/history?" + params), null);
    if (!result) return null;
    for (const { messagesAdded } of (result.history ?? []) as History)
      for (const { message } of messagesAdded ?? [])
        if (/^[a-f0-9]{1,32}$/i.test(message.id)) ids.add(message.id);
    pageToken = typeof result.nextPageToken === "string" ? result.nextPageToken : undefined;
    if (!pageToken) return { ids: [...ids], historyId: String(result.historyId) };
  }
  throw new NotificationFailure(false);
}

async function newMail(gmail: Gmail, ids: string[]): Promise<IncomingMessage[]> {
  const read = (id: string) => attempt(() => unlessMissing(labelsOf(gmail, id), null));
  const candidates = ids.slice(-100);
  const labels = await Effect.runPromise(Effect.forEach(candidates, read, { concurrency: 4 }));
  return candidates.flatMap((messageId, i) => {
    const found = labels[i];
    return found && deservesAlert(found) ? [{ messageId, inbox: found.has("INBOX") }] : [];
  });
}

async function newestUnreadByLabel(gmail: Gmail) {
  const params = new URLSearchParams({
    labelIds: "UNREAD",
    maxResults: "500",
    fields: "messages/id,nextPageToken",
  });
  const list = await gmail("/messages?" + params);
  const found = (list.messages ?? []) as { id: string }[];
  return { ids: new Set(found.map((message) => message.id)), complete: !list.nextPageToken };
}

async function isUnread(gmail: Gmail, id: string): Promise<boolean> {
  const labels = await labelsOf(gmail, id);
  return labels.has("UNREAD") && !labels.has("TRASH") && !labels.has("SPAM");
}

export async function gmailEligible(
  env: Env,
  row: Connection,
  message: IncomingMessage,
  mode: "inbox" | "all",
): Promise<boolean> {
  const gmail = await gmailFor(env, row);
  const labels = await unlessMissing(labelsOf(gmail, encodeURIComponent(message.messageId)), null);
  return labels !== null && deservesAlert(labels) && (mode === "all" || labels.has("INBOX"));
}
