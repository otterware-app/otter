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

export async function outlookCheck(
  env: Env,
  row: Connection,
  previous?: MailCursor,
  alerted: Alert[] = [],
): Promise<CheckResult> {
  const token = await accessToken(env, row);
  const root = `${env.MICROSOFT_GRAPH_URL ?? "https://graph.microsoft.com"}/v1.0`;
  const cursor: MailCursor =
    previous?.provider === "outlook"
      ? { ...previous }
      : { provider: "outlook", since: new Date().toISOString(), seen: [] };
  if (
    (cursor.watchedUntil ?? 0) < Date.now() + 86_400_000 ||
    cursor.subscriptionChanges !== OUTLOOK_CHANGES
  ) {
    await renewWatch(row, cursor, async () => {
      const expirationDateTime = new Date(Date.now() + 70 * 3_600_000).toISOString();
      let subscription: Json | undefined;
      // Graph can't change what a subscription reports: one that doesn't tell of reads is replaced.
      if (cursor.subscriptionId && cursor.subscriptionChanges !== OUTLOOK_CHANGES) {
        await json(root + `/subscriptions/${encodeURIComponent(cursor.subscriptionId)}`, token, {
          method: "DELETE",
        }).catch(() => {});
        cursor.subscriptionId = undefined;
      }
      if (cursor.subscriptionId) {
        try {
          subscription = await json(
            root + `/subscriptions/${encodeURIComponent(cursor.subscriptionId)}`,
            token,
            { method: "PATCH", body: JSON.stringify({ expirationDateTime }) },
          );
        } catch (error) {
          if (!(error instanceof MissingResource)) throw error;
        }
      }
      subscription ??= await json(root + "/subscriptions", token, {
        method: "POST",
        body: JSON.stringify({
          changeType: OUTLOOK_CHANGES,
          resource: "me/messages",
          notificationUrl: outlook.notificationUrl(env, row.email),
          clientState: await outlook.clientState(env, row.email),
          expirationDateTime,
        }),
      });
      cursor.subscriptionId = String(subscription.id);
      cursor.subscriptionChanges = OUTLOOK_CHANGES;
      cursor.watchedUntil = Date.parse(expirationDateTime);
    });
  }
  if (!previous?.since) return { cursor, messages: [] };
  const folders = await folderIds(
    ["inbox", "sentitems", "drafts", "junkemail", "deleteditems"],
    root,
    token,
  );
  const inboxId = String(folders[0]!.id);
  const excluded = new Set(folders.slice(1).map((f) => String(f.id)));
  const seen = new Set(cursor.seen ?? []);
  const params = new URLSearchParams({
    $filter: `receivedDateTime ge ${cursor.since}`,
    $orderby: "receivedDateTime asc",
    $select: "id,parentFolderId,isRead,isDraft,receivedDateTime",
    $top: "100",
  });
  let url: string | undefined = root + "/me/messages?" + params;
  const messages: IncomingMessage[] = [];
  let newest = cursor.since!;
  for (let pages = 0; url && pages < 5; pages++) {
    const result = await json(url, token);
    for (const message of (result.value ?? []) as {
      id: string;
      parentFolderId: string;
      isRead: boolean;
      isDraft: boolean;
      receivedDateTime: string;
    }[]) {
      if (message.receivedDateTime > newest) newest = message.receivedDateTime;
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      if (!message.isRead && !message.isDraft && !excluded.has(message.parentFolderId)) {
        messages.push({ messageId: message.id, inbox: message.parentFolderId === inboxId });
      }
    }
    url = typeof result["@odata.nextLink"] === "string" ? result["@odata.nextLink"] : undefined;
    if (
      url &&
      (new URL(url).origin !== new URL(root).origin || !new URL(url).pathname.startsWith("/v1.0/"))
    )
      throw new NotificationFailure(false);
    if (url && pages === 4) throw new NotificationFailure(false);
  }
  // Unread, and not deleted, sent, a draft or junk.
  type Unread = { id: string; parentFolderId: string; isDraft: boolean; isRead: boolean };
  const unread = (m: Unread) => !m.isRead && !m.isDraft && !excluded.has(m.parentFolderId);
  const select = "id,parentFolderId,isDraft,isRead";
  const gone = await cleared(
    alerted,
    async (since) => {
      const params = new URLSearchParams({
        $filter: `isRead eq false and receivedDateTime ge ${new Date(since).toISOString()}`,
        $select: select,
        $top: "500",
      });
      const result = await json(root + "/me/messages?" + params, token);
      return {
        ids: new Set(((result.value ?? []) as Unread[]).filter(unread).map((m) => m.id)),
        complete: !result["@odata.nextLink"],
      };
    },
    async (id) => {
      try {
        const path = `/me/messages/${encodeURIComponent(id)}?$select=${select}`;
        return unread((await json(root + path, token)) as unknown as Unread);
      } catch (error) {
        if (error instanceof MissingResource) return false;
        throw error;
      }
    },
  );
  return {
    cursor: { ...cursor, since: newest, seen: [...seen].slice(-500) },
    messages,
    cleared: gone,
  };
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
    const names =
      mode === "inbox" ? ["inbox"] : ["sentitems", "drafts", "junkemail", "deleteditems"];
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
