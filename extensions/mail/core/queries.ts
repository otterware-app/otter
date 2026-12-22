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
  providerFor(accountId).getMessage(accountId, messageId);
