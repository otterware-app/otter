import { validated } from "./operations/input.ts";
import type { Operations } from "@otter/runtime/effects";
import type { ChatOperations } from "@otter/contracts/agent-operations";

import type { ChatSave } from "@otter/contracts/chats";

import * as chats from "./chats.ts";

function str(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) throw new Error(`Invalid parameter: "${name}".`);
  return value;
}

function save(value: unknown): ChatSave {
  const p = value as Partial<ChatSave> | null;
  const c = p?.chat;
  if (!c || typeof c.id !== "string" || !Array.isArray(c.tabs))
    throw new Error('Invalid parameter: "chat".');
  if (!Array.isArray(p.turnIds) || !p.turnIds.every((id) => typeof id === "string"))
    throw new Error('Invalid parameter: "turnIds".');
  if (!Array.isArray(p.turns)) throw new Error('Invalid parameter: "turns".');
  if (!Array.isArray(p.removed) || !p.removed.every((id) => typeof id === "string"))
    throw new Error('Invalid parameter: "removed".');
  return {
    chat: c,
    turnIds: p.turnIds,
    turns: p.turns,
    removed: p.removed,
    settled: p.settled !== false,
  };
}

export const chatsApi: Operations<ChatOperations> = {
  list: (p) => chats.listChats(p?.owner),

  get: (p) => validated(() => chats.getChat(str(p?.id, "id"), p?.owner)),

  search: (p) => chats.searchChats(typeof p?.query === "string" ? p.query : "", p?.owner),

  save: (p) => validated(() => chats.saveChat(save(p), p?.owner, p?.recovering === true)),

  adopt: (p) =>
    validated(() => chats.adoptChat(str(p?.from, "from"), str(p?.into, "into"), p?.owner)),

  delete: (p) => validated(() => chats.deleteChat(str(p?.id, "id"), p?.owner)),
};
