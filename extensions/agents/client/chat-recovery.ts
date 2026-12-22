import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import type { ChatSave } from "@otter/contracts/chats";
import { ipc } from "@otter/client/bridge";
import { readChatStorage, writeChatStorage } from "./chat-device.ts";
import { get, type ChatOwner } from "./chat-state.ts";

// A web sign-in can reload the page. Only the changes awaiting acknowledgment need to survive it.
const MAX_CHECKPOINT_CHARS = 1_000_000;
type Checkpoint = {
  owner: string;
  pending: Map<string, ChatSave>;
  durable: boolean;
};

let checkpoint: Checkpoint | undefined;
let replay: Promise<void> | undefined;

const isSave = S.is(
  S.Struct({
    chat: S.Struct({ id: S.String, tabs: S.Array(S.Unknown) }),
    turns: S.Array(S.Struct({ id: S.String, text: S.String })),
    turnIds: S.Array(S.String),
    removed: S.Array(S.String),
  }),
);
const readPending = S.decodeUnknownSync(
  readableItems(S.declare((value): value is ChatSave => isSave(value))),
);
function read(owner: string): Checkpoint {
  const saved = readChatStorage(owner, "pending", readPending, [], MAX_CHECKPOINT_CHARS);
  const pending = new Map(saved.map((change) => [change.chat.id, change]));
  return { owner, pending, durable: true };
}

/** Two windows can have unacknowledged edits to different turns of the same chat. */
function merge(previous: ChatSave | undefined, change: ChatSave): ChatSave {
  if (!previous) return change;
  const [first, last] =
    previous.chat.updatedAt > change.chat.updatedAt ? [change, previous] : [previous, change];
  const removed = new Set([...first.removed, ...last.removed]);
  const turns = new Map([...first.turns, ...last.turns].map((turn) => [turn.id, turn]));
  for (const id of removed) turns.delete(id);
  const order = new Set([...last.turnIds, ...turns.keys()]);
  return {
    ...last,
    turnIds: [...order].filter((id) => !removed.has(id)),
    turns: [...turns.values()],
    removed: [...removed],
  };
}

function persist({ owner, pending }: Checkpoint, acknowledged?: ChatSave) {
  // Other windows can checkpoint different chats during the same expiry.
  const kept = read(owner).pending;
  if (
    acknowledged &&
    JSON.stringify(kept.get(acknowledged.chat.id)) === JSON.stringify(acknowledged)
  )
    kept.delete(acknowledged.chat.id);
  for (const [id, delta] of pending) kept.set(id, delta);
  return writeChatStorage(
    owner,
    "pending",
    kept.size ? [...kept.values()] : undefined,
    MAX_CHECKPOINT_CHARS,
  );
}

export function pauseSaves(retained: string | undefined, changes: ChatSave[]) {
  replay = undefined;
  if (checkpoint?.owner !== retained || !checkpoint?.pending.size) checkpoint = undefined;
  if (!retained || !changes.length) return;
  checkpoint ??= read(retained);
  for (const change of changes) {
    const id = change.chat.id;
    checkpoint.pending.set(id, merge(checkpoint.pending.get(id), change));
  }
  checkpoint.durable = persist(checkpoint);
}

async function restore(owner: ChatOwner, saved: Checkpoint) {
  for (const [id, delta] of saved.pending) {
    if (get().owner !== owner) return;
    await ipc("chats:save", { ...delta, owner: owner.id, recovering: true });
    if (get().owner !== owner) return;
    saved.pending.delete(id);
    saved.durable = persist(saved, delta);
  }
}

export function recoverSaves(owner: ChatOwner | null): Promise<void> | undefined {
  if (!owner) {
    if (checkpoint?.pending.size && !checkpoint.durable)
      throw new Error("Sign back in to save the chats before restarting.");
    return;
  }
  if (get().owner !== owner) return;
  if (checkpoint?.owner !== owner.id) checkpoint = read(owner.id);
  if (!checkpoint.pending.size) return;
  replay ??= restore(owner, checkpoint).finally(() => {
    if (get().owner === owner) replay = undefined;
  });
  return replay;
}
