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

export async function gmailCheck(
  env: Env,
  row: Connection,
  previous?: MailCursor,
  alerted: Alert[] = [],
): Promise<CheckResult> {
  const token = await accessToken(env, row);
  const root = `${env.NOTIFICATION_GOOGLE_API_ORIGIN ?? "https://gmail.googleapis.com"}/gmail/v1/users/me`;
  const get = (path: string) => json(root + path, token);
  const cursor: MailCursor =
    previous?.provider === "gmail" ? { ...previous } : { provider: "gmail" };
  if (!cursor.historyId)
    cursor.historyId = String((await get("/profile?fields=historyId")).historyId);
  if ((cursor.watchedUntil ?? 0) < Date.now() + 86_400_000) {
    await renewWatch(row, cursor, async () => {
      const watch = await json(root + "/watch", token, {
        method: "POST",
        body: JSON.stringify({
          topicName: env.NOTIFICATION_GOOGLE_PUSH_TOPIC || env.PUSH_TOPIC,
        }),
      });
      cursor.watchedUntil = Number(watch.expiration);
      // watch.historyId is an ending marker, never the start of the history walk.
    });
  }
  if (!previous?.historyId) return { cursor, messages: [] };
  const ids = new Set<string>();
  let page: string | undefined;
  let historyId = cursor.historyId;
  for (let pages = 0; pages < 5; pages++) {
    let result: Json;
    try {
      const params = new URLSearchParams({
        startHistoryId: cursor.historyId!,
        historyTypes: "messageAdded",
        maxResults: "100",
        fields: "history/messagesAdded/message/id,historyId,nextPageToken",
        ...(page ? { pageToken: page } : {}),
      });
      result = await get("/history?" + params);
    } catch (error) {
      if (!(error instanceof MissingResource)) throw error;
      return {
        cursor: {
          ...cursor,
          historyId: String((await get("/profile?fields=historyId")).historyId),
        },
        messages: [],
      };
    }
    for (const record of (result.history ?? []) as {
      messagesAdded?: { message: { id: string } }[];
    }[]) {
      for (const added of record.messagesAdded ?? [])
        if (/^[a-f0-9]{1,32}$/i.test(added.message.id)) ids.add(added.message.id);
    }
    historyId = String(result.historyId);
    page = typeof result.nextPageToken === "string" ? result.nextPageToken : undefined;
    if (!page) break;
    if (pages === 4) throw new NotificationFailure(false);
  }
  const messages: IncomingMessage[] = [];
  const candidates = [...ids].slice(-100);
  const batch = await Effect.runPromise(
    Effect.forEach(
      candidates,
      (id) =>
        attempt(() => get(`/messages/${id}?format=minimal&fields=id,labelIds`)).pipe(
          Effect.catch((error) =>
            error instanceof MissingResource ? Effect.succeed(null) : Effect.fail(error),
          ),
        ),
      { concurrency: 4 },
    ),
  );
  for (const message of batch) {
    if (!message) continue;
    const labels = new Set((message.labelIds as string[]) ?? []);
    if (
      labels.has("UNREAD") &&
      !["SENT", "DRAFT", "SPAM", "TRASH"].some((label) => labels.has(label))
    ) {
      messages.push({ messageId: String(message.id), inbox: labels.has("INBOX") });
    }
  }
  // Unread: neither read, nor in Trash or Spam (which a list leaves out). The metadata grant
  // allows no search, so the list is the newest unread mail, by label.
  const gone = await cleared(
    alerted,
    async () => {
      const params = new URLSearchParams({
        labelIds: "UNREAD",
        maxResults: "500",
        fields: "messages/id,nextPageToken",
      });
      const list = await get("/messages?" + params);
      const found = (list.messages ?? []) as { id: string }[];
      return { ids: new Set(found.map((m) => m.id)), complete: !list.nextPageToken };
    },
    async (id) => {
      try {
        const message = await get(`/messages/${id}?format=minimal&fields=id,labelIds`);
        const labels = new Set((message.labelIds as string[]) ?? []);
        return labels.has("UNREAD") && !labels.has("TRASH") && !labels.has("SPAM");
      } catch (error) {
        if (error instanceof MissingResource) return false;
        throw error;
      }
    },
  );
  return { cursor: { ...cursor, historyId }, messages, cleared: gone };
}
export async function gmailEligible(
  env: Env,
  row: Connection,
  message: IncomingMessage,
  mode: "inbox" | "all",
): Promise<boolean> {
  const token = await accessToken(env, row);
  try {
    const root = env.NOTIFICATION_GOOGLE_API_ORIGIN ?? "https://gmail.googleapis.com";
    const current = await json(
      `${root}/gmail/v1/users/me/messages/${encodeURIComponent(message.messageId)}?format=minimal&fields=id,labelIds`,
      token,
    );
    const labels = new Set((current.labelIds as string[]) ?? []);
    return (
      labels.has("UNREAD") &&
      !["SENT", "DRAFT", "SPAM", "TRASH"].some((label) => labels.has(label)) &&
      (mode === "all" || labels.has("INBOX"))
    );
  } catch (error) {
    if (error instanceof MissingResource) return false;
    throw error;
  }
}
