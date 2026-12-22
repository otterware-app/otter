import { evaluate } from "@otter/runtime/effects";
import * as Effect from "effect/Effect";
import { providerFor } from "./providers/index.ts";
import { getThreadMessages } from "./storage/mail-store.ts";

export const cachedSubject = Effect.fnUntraced(function* (accountId: string, threadId: string) {
  return (yield* getThreadMessages(accountId, threadId))[0]?.subject;
});

export {
  getMessageDetail as cachedMessage,
  getThreadMessages as cachedThread,
} from "./storage/mail-store.ts";
export const fetchMessage = (accountId: string, messageId: string) =>
  Effect.flatMap(
    evaluate(() => providerFor(accountId)),
    (provider) => provider.getMessage(accountId, messageId),
  );
