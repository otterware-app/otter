import { providerFor } from "./providers/index.ts";
import { attempt } from "../runtime/effects.ts";
import { getAttachmentBytes } from "./storage/attachment-cache.ts";
import { getThreadMessages } from "./storage/mail-store.ts";

export function cachedSubject(accountId: string, threadId: string) {
  return getThreadMessages(accountId, threadId)[0]?.subject;
}

export const attachmentBytes = (accountId: string, messageId: string, attachmentId: string) =>
  attempt(() => getAttachmentBytes(accountId, messageId, attachmentId));

export {
  getMessageDetail as cachedMessage,
  getThreadMessages as cachedThread,
} from "./storage/mail-store.ts";
export const fetchMessage = (accountId: string, messageId: string) =>
  providerFor(accountId).getMessage(accountId, messageId);

export { grantsService } from "./accounts/account-store.ts";
