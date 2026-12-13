import type { ChatSave, ChatTurn } from "@otter/contracts/chats";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { request } from "@otter/client/bridge";
import { pauseSaves } from "./chat-recovery.ts";
import { get, type ChatOwner, type Conversation } from "./chat-state.ts";

/** A fork can share the same turn object with its source. */
export let stored = new WeakMap<ChatTurn, string>();
export const coreTurns = new Map<string, Set<string>>();
const timers = new Map<string, Fiber.Fiber<void>>();
const saving = new Map<string, Fiber.Fiber<void>>();
const queued = new Set<string>();
const failed = new Set<string>();

export const writing = (id: string) => saving.has(id);
export const hasPendingSave = (id: string) => writing(id) || timers.has(id) || failed.has(id);

function changes(conversation: Conversation): ChatSave {
  const {
    openRequest: _open,
    loaded: _loaded,
    lastMessageAt: _last,
    turns,
    ...chat
  } = conversation;
  const changed = turns.filter((turn) => stored.get(turn) !== chat.id);
  const turnIds = turns.map((turn) => turn.id);
  const kept = new Set(turnIds);
  const removed = [...(coreTurns.get(chat.id) ?? [])].filter((key) => !kept.has(key));
  return { chat, turns: changed, turnIds, removed, settled: !get().runs[chat.id] };
}

export function resetSaves(retained: string | undefined) {
  const { owner, conversations } = get();
  const pending =
    owner && owner.id === retained
      ? conversations.filter((c) => c.loaded && c.turns.length && hasPendingSave(c.id)).map(changes)
      : [];
  pauseSaves(retained, pending);
  const active = [...timers.values(), ...saving.values()];
  timers.clear();
  saving.clear();
  queued.clear();
  failed.clear();
  coreTurns.clear();
  stored = new WeakMap();
  // Interrupting can synchronously resume a waiting delete or flush. Publish the new owner first.
  return () => {
    for (const fiber of active) fiber.interruptUnsafe();
  };
}

const saveLatest = Effect.fn("Chats.save")(function* (id: string, owner: ChatOwner) {
  const conversation = get().conversations.find((c) => c.id === id);
  if (!conversation?.loaded || !conversation.turns.length) {
    failed.delete(id);
    return;
  }
  const delta = changes(conversation);
  // A reply can be lost after the write. A retry or checkpoint must account for both versions.
  coreTurns.set(id, new Set([...delta.removed, ...delta.turnIds]));
  const result = yield* Effect.result(request("chats:save", { ...delta, owner: owner.id }));
  if (get().owner !== owner) return;
  if (result._tag === "Failure") {
    failed.add(id);
    return;
  }
  failed.delete(id);
  coreTurns.set(id, new Set(delta.turnIds));
  for (const turn of delta.turns) stored.set(turn, id);
});

function cancelTimer(id: string) {
  timers.get(id)?.interruptUnsafe();
  timers.delete(id);
}

/** Only one snapshot of a chat can be awaiting acknowledgement. Coalesce newer edits behind it. */
function saveNow(id: string, owner: ChatOwner) {
  cancelTimer(id);
  if (writing(id)) {
    queued.add(id);
    return;
  }
  const fiber = Effect.runFork(
    Effect.gen(function* () {
      do {
        if (get().owner !== owner) return;
        cancelTimer(id);
        queued.delete(id);
        yield* saveLatest(id, owner);
      } while (queued.has(id));
    }),
  );
  saving.set(id, fiber);
  fiber.addObserver((exit) => {
    if (saving.get(id) !== fiber) return;
    saving.delete(id);
    if (exit._tag === "Failure") failed.add(id);
  });
}

export function scheduleSave(id: string) {
  const { owner } = get();
  if (!owner || timers.has(id)) return;
  timers.set(
    id,
    Effect.runFork(
      Effect.sleep(1500).pipe(
        Effect.map(() => {
          if (get().owner !== owner) return;
          timers.delete(id);
          saveNow(id, owner);
        }),
      ),
    ),
  );
}

export function saveAccepted(id: string) {
  const { owner } = get();
  if (owner && timers.has(id)) saveNow(id, owner);
}

export const flushSave = Effect.fn("Chats.flushSave")(function* (id: string, owner: ChatOwner) {
  if (get().owner !== owner) return;
  if (timers.has(id) || failed.has(id)) saveNow(id, owner);
  const active = saving.get(id);
  if (active) yield* Fiber.await(active);
});

/** Drain changes made while waiting too. Retry each failed chat once per flush. */
export const flushSaves = Effect.fn("Chats.flushSaves")(function* (owner: ChatOwner) {
  if (get().owner !== owner) return;
  for (const id of failed) saveNow(id, owner);
  while (timers.size || saving.size) {
    for (const id of timers.keys()) saveNow(id, owner);
    yield* Fiber.awaitAll([...saving.values()]);
    if (get().owner !== owner) return;
  }
  if (failed.size) return yield* Effect.fail(new Error("Couldn't save the chats."));
});

export const deleteAfterSaving = Effect.fn("Chats.delete")(function* (
  id: string,
  owner: ChatOwner,
) {
  if (get().owner !== owner) return;
  cancelTimer(id);
  queued.delete(id);
  const active = saving.get(id);
  if (active) yield* Fiber.await(active);
  if (get().owner !== owner) return;
  failed.delete(id);
  coreTurns.delete(id);
  yield* request("chats:delete", { id, owner: owner.id });
});
