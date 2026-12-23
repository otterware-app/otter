import { captureAccount } from "@otter/runtime/account-copy";
import { backendState } from "@otter/runtime/scope";

const turnChats = backendState(() => new Map<string, { chatId: string; current: () => boolean }>());
const KEPT = 500;

export function setTurnChat(requestId: string, chatId: string): void {
  const chats = turnChats.current();
  chats.set(requestId, { chatId, current: captureAccount() });
  if (chats.size > KEPT) chats.delete(chats.keys().next().value!);
}

export function turnChat(requestId: string | undefined) {
  const turn = requestId && turnChats.current().get(requestId);
  return turn && turn.current() ? turn.chatId : undefined;
}
