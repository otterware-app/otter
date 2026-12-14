/**
 * Outlook push notifications: a Graph subscription to the mailbox's messages
 * sends every change to the relay (`/push/outlook/:email`), which passes it
 * on to the devices as Gmail's are. The relay says where to send them and
 * the `clientState` it checks them against (`/v1/outlook/watch`). Each device
 * keeps its own subscription, renewed a day before it lapses; mail
 * subscriptions last at most three days. A device that can't subscribe polls.
 */

import type { OutlookWatchResponse } from "@otter/contracts/relay";

import { mailActivity, requestSignal } from "../../activity.ts";
import { logger } from "@otter/runtime/logger";
import * as mailStore from "../../storage/mail-store.ts";
import { relayRequest } from "@otter/runtime/identity/otter-account";
import { graph, isNotFound, isUnresolvedNotificationUrl } from "@otter/runtime/connections/graph";

const LIFETIME_MS = 70 * 60 * 60_000;
const RENEW_BEFORE_MS = 24 * 60 * 60_000;

type Subscription = { id: string; notificationUrl: string; expiration: number };

const subscriptionKey = (accountId: string) => `outlookSubscription:${accountId}`;

function readSubscription(accountId: string): Subscription | null {
  try {
    return JSON.parse(mailStore.getKv(subscriptionKey(accountId)) || "null") as Subscription | null;
  } catch {
    return null;
  }
}

export async function renewSubscription(accountId: string): Promise<boolean> {
  const owner = mailActivity(accountId);
  const current = readSubscription(accountId);
  if (current && current.expiration - Date.now() > RENEW_BEFORE_MS) return true;
  try {
    const target = await relayRequest<OutlookWatchResponse>("POST", "/v1/outlook/watch", {
      email: accountId,
    });
    owner.assertActive();
    const signal = requestSignal(owner);
    const expiration = Date.now() + LIFETIME_MS;
    const expirationDateTime = new Date(expiration).toISOString();
    let id: string | null = null;
    if (current?.notificationUrl === target.notificationUrl) {
      try {
        await graph(accountId, `/subscriptions/${encodeURIComponent(current.id)}`, {
          method: "PATCH",
          signal,
          body: { expirationDateTime },
        });
        id = current.id;
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
    }
    // Graph checks the relay answers before it subscribes (the validation handshake).
    id ??= (
      await graph<{ id: string }>(accountId, "/subscriptions", {
        method: "POST",
        signal,
        body: {
          changeType: "created,updated,deleted",
          notificationUrl: target.notificationUrl,
          resource: "me/messages",
          expirationDateTime,
          clientState: target.clientState,
        },
      })
    ).id;
    owner.assertActive();
    mailStore.setKv(
      subscriptionKey(accountId),
      JSON.stringify({
        id,
        notificationUrl: target.notificationUrl,
        expiration,
      } satisfies Subscription),
    );
    logger.info("outlook-watch", "Watching", { accountId, until: expirationDateTime });
    return true;
  } catch (err) {
    if (!owner.current()) return false;
    if (isUnresolvedNotificationUrl(err))
      logger.warn("outlook-watch", "Outlook couldn't reach the relay; polling", {
        accountId,
        error: String(err),
      });
    else logger.failure("outlook-watch", `Couldn't watch ${accountId}`, err);
    return false;
  }
}

export async function endSubscription(accountId: string): Promise<void> {
  const current = readSubscription(accountId);
  mailStore.setKv(subscriptionKey(accountId), "");
  if (!current) return;
  await graph(accountId, `/subscriptions/${encodeURIComponent(current.id)}`, {
    method: "DELETE",
  }).catch(() => {});
}
