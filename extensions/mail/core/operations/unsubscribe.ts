import { requiredMailbox } from "./input.ts";
import * as Effect from "effect/Effect";
import { attempt, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { getUnsubscribe, isUnsubscribed, unsubscribe } from "../unsubscribe.ts";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export const unsubscribeOperations = {
  getUnsubscribe: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = str(p?.messageId);
      if (!messageId) return yield* Effect.fail(new Error("accountId and messageId are required."));
      const info = yield* attempt(() => getUnsubscribe(accountId, messageId));
      return info ? { ...info, unsubscribed: isUnsubscribed(accountId, str(p?.fromEmail)) } : null;
    }),

  unsubscribe: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = str(p?.messageId);
      if (!messageId) return yield* Effect.fail(new Error("accountId and messageId are required."));
      return yield* attempt(() => unsubscribe(accountId, messageId));
    }),
} satisfies Partial<Operations<MailOperations>>;
