import { undisturbed } from "@otter/runtime/sql-client";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { evaluate } from "@otter/runtime/effects";
import * as S from "effect/Schema";
/**
 * Outlook push notifications: a Graph subscription to the mailbox's messages
 * sends every change to the relay (`/push/outlook/:email`), which passes it
 * on to the devices as Gmail's are. The relay says where to send them and
 * the `clientState` it checks them against (`/v1/outlook/watch`). Each device
 * keeps its own subscription, renewed a day before it lapses; mail
 * subscriptions last at most three days. A device that can't subscribe polls.
 */

import { withId } from "./answers.ts";

import { mailActivity, duringActivity } from "../../activity.ts";
import { logger } from "@otter/runtime/logger";
import * as mailStore from "../../storage/mail-store.ts";
import { relayRequest } from "@otter/runtime/identity/otter-account";
import {
  askGraph,
  tellGraph,
  isNotFound,
  isUnresolvedNotificationUrl,
} from "@otter/runtime/connections/graph";

const LIFETIME_MS = 70 * 60 * 60_000;
const RENEW_BEFORE_MS = 24 * 60 * 60_000;

const subscription = S.StructWithRest(
  S.Struct({
    id: S.String,
    notificationUrl: S.String,
    expiration: S.Finite,
  }),
  [S.Record(recordKey, S.Unknown)],
);
const decodeSubscription = S.decodeUnknownOption(S.fromJsonString(subscription));

type Subscription = typeof subscription.Type;
const destination = S.Struct({ notificationUrl: S.String, clientState: S.String });
const decodeDestination = S.decodeUnknownSync(destination);

const subscriptionKey = (accountId: string) => `outlookSubscription:${accountId}`;

const readSubscription = Effect.fnUntraced(function* (accountId: string) {
  return Option.getOrNull(decodeSubscription(yield* mailStore.getKv(subscriptionKey(accountId))));
});

export const renewSubscription = Effect.fnUntraced(function* (
  accountId: string,
): Effect.fn.Return<boolean, Error> {
  const owner = mailActivity(accountId);
  const current = yield* readSubscription(accountId);
  if (current && current.expiration - Date.now() > RENEW_BEFORE_MS) return true;
  const result = yield* Effect.result(
    Effect.gen(function* () {
      const response = yield* Effect.uninterruptible(
        relayRequest<unknown>("POST", "/v1/outlook/watch", {
          email: accountId,
        }),
      );
      const target = yield* evaluate(() => decodeDestination(response));
      yield* evaluate(owner.assertActive);
      const expiration = Date.now() + LIFETIME_MS;
      const expirationDateTime = new Date(expiration).toISOString();
      let id: string | null = null;
      if (current?.notificationUrl === target.notificationUrl) {
        id = yield* duringActivity(
          owner,
          tellGraph(accountId, `/subscriptions/${encodeURIComponent(current.id)}`, {
            method: "PATCH",
            body: { expirationDateTime },
          }),
        ).pipe(
          Effect.as(current.id),
          Effect.catchTag("GraphError", (error) =>
            isNotFound(error) ? Effect.succeed(null) : Effect.fail(error),
          ),
        );
      }
      // Graph checks the relay answers before it subscribes (the validation handshake).
      id ??= (yield* duringActivity(
        owner,
        askGraph(withId, accountId, "/subscriptions", {
          method: "POST",
          body: {
            changeType: "created,updated,deleted",
            notificationUrl: target.notificationUrl,
            resource: "me/messages",
            expirationDateTime,
            clientState: target.clientState,
          },
        }),
      )).id;
      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(owner.assertActive);
          yield* mailStore.setKv(
            subscriptionKey(accountId),
            JSON.stringify({
              ...current,
              id,
              notificationUrl: target.notificationUrl,
              expiration,
            } satisfies Subscription),
          );
          logger.info("outlook-watch", "Watching", { accountId, until: expirationDateTime });
        }),
      );
    }),
  );
  if (Result.isSuccess(result)) return true;
  const err = result.failure;
  if (!owner.current()) return false;
  if (isUnresolvedNotificationUrl(err))
    logger.warn("outlook-watch", "Outlook couldn't reach the relay; polling", {
      accountId,
      error: String(err),
    });
  else logger.failure("outlook-watch", `Couldn't watch ${accountId}`, err);
  return false;
});

export const endSubscription = Effect.fnUntraced(function* (
  accountId: string,
): Effect.fn.Return<void, Error> {
  const current = yield* undisturbed(
    Effect.tap(readSubscription(accountId), () => mailStore.setKv(subscriptionKey(accountId), "")),
  );
  if (!current) return;
  yield* tellGraph(accountId, `/subscriptions/${encodeURIComponent(current.id)}`, {
    method: "DELETE",
  }).pipe(Effect.ignore);
});
