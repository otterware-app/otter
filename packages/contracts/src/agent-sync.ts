/**
 * What follows the Otter account to each device, all of it in one store: its preferences, its
 * mailboxes, its agents and chats. The relay keeps it (a store per Otter account, every write in
 * one order, each numbered by `version`) and every device keeps a copy it reads from, so the app
 * never waits on the network. A device changes its copy at once with a mutation and sends the
 * mutation to the relay, which applies it the same way (`applyMutation`, here, for both). Taking
 * the entries written since its `version`, a device writes them over its copy and applies again
 * the mutations the relay hasn't had yet: its copy is always the relay's plus what it hasn't sent.
 *
 * Entries, by key (a value of null is gone, and stays gone):
 *   agent/<id>                    AgentRecord: what every device shares
 *   agent-device/<id>/<device>    one device's own settings for it (a CLI's path)
 *   secret/<id>/<name>            its key or token, sealed by the relay
 *   selected                      the agent new chats start with
 *   chat/<id>                     ChatRecord: a chat without its turns
 *   turn/<chat>/<id>              TurnRecord: one of its turns, where it sits
 *   pref/<name>                   one preference: a UI key (`otter:theme`), an app setting
 *                                 (`settings:notificationsMode`) or `keybindings`
 *   mailbox/<address>             MailboxRecord: a mailbox, by its address lower-cased
 *
 * The wire names (`/v1/agent-sync`, the `agent-sync` event) are from when it held only agents.
 */

import * as Effect from "effect/Effect";
import type { Chat, ChatTurn } from "./chats.ts";
import type { ResourceKind } from "./connections.ts";
import type { AliasMailbox, ImapSettings, MailProviderKind } from "./mail.ts";
import type { AliasPictures } from "./relay.ts";

export interface AgentRecord {
  id: string;
  kind: string;
  name: string;
  avatar?: string;
  settings: Record<string, unknown>;
  /** Where it sits among the agents: they're listed in the order they were added. */
  addedAt: number;
}

export type ChatRecord = Omit<Chat, "turns">;

export interface TurnRecord {
  position: number;
  turn: ChatTurn;
}

/**
 * A mailbox as every device of the account knows it: never its sign-in or password, which stay
 * on the device that signed in. `signature` is kept for Outlook and IMAP (Gmail keeps its own),
 * `sendAs` and `aliasMailboxes` for IMAP (Gmail and Outlook read theirs from the server).
 */
export interface MailboxRecord {
  email: string;
  provider: MailProviderKind;
  imap?: ImapSettings;
  /** What its sign-in was granted; absent: every service. */
  services?: ResourceKind[];
  name?: string;
  picture?: string;
  displayName?: string;
  color?: string;
  customPicture?: string;
  aliasPictures?: AliasPictures;
  signature?: string;
  sendAs?: string[];
  aliasMailboxes?: AliasMailbox[];
  /** Where it sits among the mailboxes before they're arranged: the order they were added. */
  addedAt: number;
}

export type MailboxFields = Omit<MailboxRecord, "email" | "addedAt">;

export type AgentMutation =
  /** Makes the agent, or changes it: its settings are merged, key by key. */
  | {
      op: "agent.set";
      id: string;
      kind: string;
      name?: string;
      avatar?: string | null;
      settings?: Record<string, unknown>;
      addedAt?: number;
    }
  | { op: "agent.device"; id: string; device: string; settings: Record<string, unknown> }
  | { op: "agent.remove"; id: string }
  | { op: "secret.set"; agent: string; name: string; value: string | null }
  | { op: "select"; id: string | null }
  /** Makes the chat or changes the fields given. `ifNewer`: only over an older one (a device's first upload). */
  | { op: "chat.set"; chat: Partial<ChatRecord> & { id: string }; ifNewer?: true }
  /**
   * Removes the chat. `into`: it was moved into that chat, so its turns not in `known` (another
   * device's, not yet heard of where it was moved) go after that chat's rather than with it.
   */
  | { op: "chat.delete"; id: string; into?: { chat: string; known: string[] } }
  /**
   * Writes `put`, numbers the chat's turns in `order`'s order, and removes `removed`. Turns the
   * relay has that the device hasn't heard of (another device's) keep their place after.
   */
  | {
      op: "turns";
      chat: string;
      put: ChatTurn[];
      order: string[];
      removed?: string[];
      /**
       * A device's first upload of what it kept before: a turn the account already has keeps
       * its content, taking back only what the old relay copy cut (outputs, pictures), and a
       * removed one stays removed.
       */
      imported?: true;
    }
  /** Sets one preference; null clears it. `missing`: only if the account has none. */
  | { op: "pref.set"; name: string; value: unknown; missing?: true }
  /** Adds the mailbox, or adds it again after it was removed: over what's kept of it, if anything. */
  | { op: "mailbox.add"; mailbox: MailboxRecord }
  /**
   * Changes the fields given (null takes one away) of a mailbox the account has. `missing`: only
   * those it has none of.
   */
  | {
      op: "mailbox.set";
      email: string;
      fields: { [K in keyof MailboxFields]?: MailboxFields[K] | null };
      missing?: true;
    }
  | { op: "mailbox.remove"; email: string };

export interface AgentChange {
  key: string;
  value: unknown;
}

// POST /v1/agent-sync  ← AgentSyncRequest → AgentSyncResponse
//
// Applies `mutations` in order (each once: a device numbers them, and the relay remembers the
// last it applied for that device, `lastMutationId`), then answers the entries written after
// `since`, up to a page (`more`: ask again from `version`). The account's other devices hear
// `{ type: "agent-sync" }` (relay.ts).

export interface AgentSyncRequest {
  /** This device's: the relay counts its mutations by it. */
  client: string;
  since: number;
  mutations: { id: number; mutation: AgentMutation }[];
}

export interface AgentSyncResponse {
  version: number;
  lastMutationId: number;
  changes: AgentChange[];
  more: boolean;
}

/** One request's mutations, at most, so a long upload goes in parts. */
export const AGENT_SYNC_BATCH = { mutations: 200, bytes: 4_000_000 } as const;
export const AGENT_SYNC_TURNS = 5_000;
/** Entries in one answer. */
export const AGENT_SYNC_PAGE = 500;
/** A turn, at most, as kept: the relay keeps rows up to 2 MB. */
const TURN_BYTES = 1_000_000;

export const agentKey = (id: string) => `agent/${id}`;
export const agentDeviceKey = (id: string, device: string) => `agent-device/${id}/${device}`;
export const secretKey = (agent: string, name: string) => `secret/${agent}/${name}`;
export const SELECTED_KEY = "selected";
export const chatKey = (id: string) => `chat/${id}`;
export const turnKey = (chat: string, id: string) => `turn/${chat}/${id}`;
export const prefKey = (name: string) => `pref/${name}`;
export const mailboxKey = (email: string) => `mailbox/${email.toLowerCase()}`;
/** Every key under `prefix` sorts between it and this. */
export const prefixEnd = (prefix: string) =>
  `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`;

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** A turn too big to keep gives up its steps' outputs, then its pictures: the same on every device. */
export function fitTurn(turn: ChatTurn): ChatTurn {
  if (bytes(turn) <= TURN_BYTES) return turn;
  let fitted: ChatTurn = {
    ...turn,
    items: turn.items?.map((item) =>
      item.kind === "step" && item.output !== undefined
        ? {
            ...item,
            output: item.output.length > 2000 ? `${item.output.slice(0, 2000)}…` : item.output,
          }
        : item,
    ),
  };
  if (bytes(fitted) > TURN_BYTES)
    fitted = { ...fitted, attachments: fitted.attachments?.map(({ thumb: _thumb, ...a }) => a) };
  if (bytes(fitted) > TURN_BYTES)
    fitted = { ...fitted, text: `${fitted.text.slice(0, TURN_BYTES / 4)}…` };
  return fitted;
}

/** `kept` with what the old relay copy cut from it (a step's output, a picture) back from `whole`. */
function restored(kept: ChatTurn, whole: ChatTurn): ChatTurn {
  return {
    ...kept,
    ...(kept.items && {
      items: kept.items.map((item, i) => {
        const full = whole.items?.[i];
        return item.kind === "step" &&
          full?.kind === "step" &&
          item.output?.endsWith("…") &&
          full.output?.startsWith(item.output.slice(0, -1))
          ? { ...item, output: full.output }
          : item;
      }),
    }),
    ...(kept.attachments && {
      attachments: kept.attachments.map((a) => {
        const thumb = a.thumb ?? whole.attachments?.find((b) => b.name === a.name)?.thumb;
        return thumb ? { ...a, thumb } : a;
      }),
    }),
  };
}

/**
 * What the store holds, for `applyMutation`: `undefined` never written, `null` gone.
 * `removeTurns` drops every turn of a chat, with no trace: the chat's own entry says it's gone.
 */
export interface AgentStore<E = never> {
  get(key: string): Effect.Effect<unknown, E>;
  set(key: string, value: unknown): Effect.Effect<void, E>;
  /** Every turn of a chat, the ones gone too (as null). Read at once: a chat can have thousands. */
  turns(chat: string): Effect.Effect<unknown[], E>;
  removeTurns(chat: string): Effect.Effect<void, E>;
  deviceKeys(agent: string): Effect.Effect<string[], E>;
  secretKeys(agent: string): Effect.Effect<string[], E>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const turnRecords = <E>(store: AgentStore<E>, chat: string) =>
  Effect.map(store.turns(chat), (records) =>
    records.filter((record): record is TurnRecord => !!record),
  );

/** The turns of `from` not in `known`, nor in `into`'s chat, go after that chat's. */
const moveUnheard = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  from: string,
  into: { chat: string; known: string[] },
) {
  const known = new Set(into.known);
  const kept = yield* turnRecords(store, into.chat);
  const have = new Set(kept.map(({ turn }) => turn.id));
  let position = kept.reduce((max, record) => Math.max(max, record.position), -1);
  for (const { turn } of (yield* turnRecords(store, from)).sort((a, b) => a.position - b.position))
    if (!known.has(turn.id) && !have.has(turn.id))
      yield* store.set(turnKey(into.chat, turn.id), {
        position: ++position,
        turn,
      } satisfies TurnRecord);
});

type Mutation<Op extends AgentMutation["op"]> = Extract<AgentMutation, { op: Op }>;

const exists = <E>(store: AgentStore<E>, key: string) => Effect.map(store.get(key), isObject);

const setAgent = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  mutation: Mutation<"agent.set">,
) {
  const key = agentKey(mutation.id);
  const current = yield* store.get(key);
  const isGone = current === null;
  const isNameless = !isObject(current) && !mutation.name;
  if (isGone || isNameless) return;
  const before: Partial<AgentRecord> = isObject(current) ? current : {};
  const { id: _id, kind, name, settings, addedAt, avatar: worn, ...fromNewerOtter } = before;
  const next: AgentRecord = {
    id: mutation.id,
    kind: kind ?? mutation.kind,
    name: mutation.name ?? name ?? "",
    settings: { ...settings, ...mutation.settings },
    addedAt: addedAt ?? mutation.addedAt ?? 0,
    ...fromNewerOtter,
  };
  const avatar = mutation.avatar === undefined ? worn : mutation.avatar;
  if (avatar) next.avatar = avatar;
  yield* store.set(key, next);
});

const setDeviceSettings = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  mutation: Mutation<"agent.device">,
) {
  if (!(yield* exists(store, agentKey(mutation.id)))) return;
  const key = agentDeviceKey(mutation.id, mutation.device);
  const before = yield* store.get(key);
  yield* store.set(key, { ...(isObject(before) ? before : {}), ...mutation.settings });
});

const removeAgent = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  { id }: Mutation<"agent.remove">,
) {
  yield* store.set(agentKey(id), null);
  for (const key of yield* store.deviceKeys(id)) yield* store.set(key, null);
  for (const key of yield* store.secretKeys(id)) yield* store.set(key, null);
  if ((yield* store.get(SELECTED_KEY)) === id) yield* store.set(SELECTED_KEY, null);
});

const setSecret = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  { agent, name, value }: Mutation<"secret.set">,
) {
  if (yield* exists(store, agentKey(agent)))
    yield* setOrClear(store, secretKey(agent, name), value);
});

const setOrClear = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  key: string,
  value: unknown,
) {
  const nothingToClear = value === null && (yield* store.get(key)) == null;
  if (!nothingToClear) yield* store.set(key, value);
});

const selectAgent = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  { id }: Mutation<"select">,
) {
  if (id === null || (yield* exists(store, agentKey(id)))) yield* store.set(SELECTED_KEY, id);
});

const setChat = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  { chat, ifNewer }: Mutation<"chat.set">,
) {
  const key = chatKey(chat.id);
  const current = yield* store.get(key);
  if (current === null) return;
  if (!isObject(current)) {
    if (chat.provider && chat.createdAt !== undefined) yield* store.set(key, { ...chat });
    return;
  }
  const before = current as unknown as ChatRecord;
  if (ifNewer && before.updatedAt >= (chat.updatedAt ?? 0)) return;
  yield* store.set(key, { ...before, ...chat });
});

const deleteChat = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  { id, into }: Mutation<"chat.delete">,
) {
  if ((yield* store.get(chatKey(id))) === null) return;
  if (into && (yield* exists(store, chatKey(into.chat)))) yield* moveUnheard(store, id, into);
  yield* store.set(chatKey(id), null);
  yield* store.removeTurns(id);
});

function orderKeepingUnheardInPlace(stored: Iterable<TurnRecord>, order: string[]): string[] {
  const known = new Set(order);
  const first: string[] = [];
  const following = new Map(order.map((id) => [id, [] as string[]]));
  let unheard = first;
  for (const { turn } of [...stored].sort((a, b) => a.position - b.position)) {
    if (known.has(turn.id)) unheard = following.get(turn.id)!;
    else unheard.push(turn.id);
  }
  return [...first, ...order.flatMap((id) => [id, ...following.get(id)!])];
}

const writeTurns = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  mutation: Mutation<"turns">,
) {
  const { chat, imported } = mutation;
  if (!(yield* exists(store, chatKey(chat)))) return;
  const removed = new Set(mutation.removed);
  for (const id of removed) {
    const key = turnKey(chat, id);
    if ((yield* store.get(key)) !== undefined) yield* store.set(key, null);
  }

  const stored = new Map(
    (yield* turnRecords(store, chat)).map((record) => [record.turn.id, record]),
  );
  const put = new Map(mutation.put.map((turn) => [turn.id, turn]));
  const order = mutation.order.filter((id) => !removed.has(id));

  for (const [position, id] of orderKeepingUnheardInPlace(stored.values(), order).entries()) {
    const key = turnKey(chat, id);
    const turn = put.get(id);
    const before = stored.get(id);
    if (!turn) {
      if (before && before.position !== position) yield* store.set(key, { ...before, position });
      continue;
    }
    const removedBeforeImport = imported && (yield* store.get(key)) === null;
    if (removedBeforeImport) continue;
    const content = imported && before ? restored(before.turn, turn) : turn;
    yield* store.set(key, { position, turn: fitTurn(content) } satisfies TurnRecord);
  }
});

const setPreference = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  { name, value, missing }: Mutation<"pref.set">,
) {
  const key = prefKey(name);
  if (missing && (yield* store.get(key)) !== undefined) return;
  yield* setOrClear(store, key, value);
});

const addMailbox = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  { mailbox }: Mutation<"mailbox.add">,
) {
  const key = mailboxKey(mailbox.email);
  const current = yield* store.get(key);
  const before = isObject(current) ? current : {};
  yield* store.set(key, {
    ...before,
    ...mailbox,
    ...(typeof before.addedAt === "number" && { addedAt: before.addedAt }),
  });
});

const setMailboxFields = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  mutation: Mutation<"mailbox.set">,
) {
  const key = mailboxKey(mutation.email);
  const before = yield* store.get(key);
  if (!isObject(before)) return;
  const next: Record<string, unknown> = { ...before };
  const canChange = (field: string) =>
    field !== "email" && field !== "addedAt" && !(mutation.missing && field in next);
  for (const [field, value] of Object.entries(mutation.fields)) {
    if (value === undefined || !canChange(field)) continue;
    if (value === null) delete next[field];
    else next[field] = value;
  }
  yield* store.set(key, next);
});

const removeMailbox = Effect.fnUntraced(function* <E>(
  store: AgentStore<E>,
  { email }: Mutation<"mailbox.remove">,
) {
  const key = mailboxKey(email);
  if ((yield* store.get(key)) !== null) yield* store.set(key, null);
});

const APPLY: {
  [Op in AgentMutation["op"]]: <E>(
    store: AgentStore<E>,
    mutation: Mutation<Op>,
  ) => Effect.Effect<void, E>;
} = {
  "agent.set": setAgent,
  "agent.device": setDeviceSettings,
  "agent.remove": removeAgent,
  "secret.set": setSecret,
  select: selectAgent,
  "chat.set": setChat,
  "chat.delete": deleteChat,
  turns: writeTurns,
  "pref.set": setPreference,
  "mailbox.add": addMailbox,
  "mailbox.set": setMailboxFields,
  "mailbox.remove": removeMailbox,
};

/** The one place a mutation becomes entries: the relay and each device run it alike. */
export const applyMutation = <E>(store: AgentStore<E>, mutation: AgentMutation) =>
  Effect.suspend(() => {
    if (!Object.hasOwn(APPLY, mutation.op)) return Effect.void;
    const apply = APPLY[mutation.op] as (
      store: AgentStore<E>,
      mutation: AgentMutation,
    ) => Effect.Effect<void, E>;
    return apply(store, mutation);
  });
