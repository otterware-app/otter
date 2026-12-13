import { captureAccount } from "../runtime/account-copy.ts";
import { backendCache } from "../runtime/cache.ts";

const turnChats = backendCache(() => new Map<string, { chatId: string; current: () => boolean }>());
const KEPT = 500;

export function setTurnChat(requestId: string, chatId: string): void {
  const chats = turnChats();
  chats.set(requestId, { chatId, current: captureAccount() });
  if (chats.size > KEPT) chats.delete(chats.keys().next().value!);
}

export function turnChat(requestId: string | undefined) {
  const turn = requestId && turnChats().get(requestId);
  return turn && turn.current() ? turn.chatId : undefined;
}
