import { evaluate } from "@otter/runtime/effects";
import { atomic } from "../../storage/database.ts";
import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import * as S from "effect/Schema";
import { logger } from "@otter/runtime/logger";
import * as mailStore from "../../storage/mail-store.ts";
import { mailActivity } from "../../activity.ts";
import { askGmail } from "./request.ts";

const RENEW_AFTER_MS = 24 * 60 * 60_000;

const watchAnswer = S.Struct({ expiration: S.optional(S.NullOr(S.String)) });
const readWatchAnswer = S.decodeUnknownEffect(watchAnswer);
const watchState = S.StructWithRest(
  S.Struct({
    topic: S.String,
    renewedAt: S.Finite,
    expiration: S.Finite,
  }),
  [S.Record(recordKey, S.Unknown)],
);
const decodeWatchState = S.decodeUnknownSync(watchState);

type Watch = typeof watchState.Type;

const watchKey = (accountId: string) => `gmailWatch:${accountId}`;

const readWatch = Effect.fnUntraced(function* (accountId: string) {
  const saved = yield* mailStore.getKv(watchKey(accountId));
  if (!saved) return null;
  try {
    return decodeWatchState(JSON.parse(saved));
  } catch {
    return null;
  }
});

/**
 * Starts or renews the account's watch when it needs it. Answers whether
 * Gmail is publishing for it; one that fails (signed out, offline) is left to
 * polling and retried next time.
 */
export const renewWatch = Effect.fnUntraced(function* (
  accountId: string,
  topic: string,
): Effect.fn.Return<boolean, Error> {
  const owner = mailActivity(accountId);
  const watch = yield* readWatch(accountId);
  if (watch?.topic === topic && Date.now() - watch.renewedAt < RENEW_AFTER_MS) {
    return watch.expiration > Date.now();
  }
  const result = yield* Effect.result(
    Effect.gen(function* () {
      const response = yield* askGmail(readWatchAnswer, accountId, "/watch", {
        method: "POST",
        body: { topicName: topic },
      });
      yield* atomic(
        Effect.gen(function* () {
          yield* evaluate(owner.assertActive);
          const expiration = Number(response.expiration ?? 0);
          yield* mailStore.setKv(
            watchKey(accountId),
            JSON.stringify({ ...watch, topic, renewedAt: Date.now(), expiration } satisfies Watch),
          );
          logger.info("gmail-watch", "Watching", {
            accountId,
            until: new Date(expiration).toISOString(),
          });
        }),
      );
    }),
  );
  if (Result.isSuccess(result)) return true;
  const err = result.failure;
  if (!owner.current()) return false;
  logger.failure("gmail-watch", `Couldn't watch ${accountId}`, err);
  return false;
});
