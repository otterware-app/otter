import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as FiberSet from "effect/FiberSet";
import { subscribe } from "@otter/runtime/background";
import type { ChatDevice as Device } from "@otter/contracts/agent-operations";
import { chatKey, turnKey, type AgentMutation, type ChatRecord } from "@otter/contracts/agent-sync";
import {
  LOCAL_AGENT_KINDS,
  type Chat,
  type ChatListing,
  type ChatMessageMatch,
  type ChatSave,
  type ChatTurn,
} from "@otter/contracts/chats";
import { matchMessage, messageSnippet, messageTokens } from "@otter/shared/chat-search";

import { platform } from "@otter/runtime/platform";
import { AccountChanged, activeAccountDataId, captureAccount } from "@otter/runtime/account-copy";
import {
  accountDb,
  deviceId,
  entry,
  mutate,
  onSynced,
  ownsAccountData,
  entryRemoved,
  undisturbed,
} from "@otter/runtime/identity/account-sync";
import { getProviderSettings } from "./settings.ts";
import { logger } from "@otter/runtime/logger";
import { getOtterUser } from "@otter/runtime/identity/otter-account";

/**
 * Agent chats (contracts' chats.ts), the account's (agent-sync.ts): read from this device's copy,
 * a chat and each of its turns an entry. The renderer saves each change as it comes, sending
 * only the turns that changed: a long chat that streams writes one turn, not itself whole.
 */

export { CHATS_CHANGED } from "@otter/runtime/identity/account-sync";

/**
 * What the account keeps may come from a newer Otter on another device: checked only for what
 * tells it is a chat or a turn, and kept whole, so nothing this version doesn't know is lost.
 */
const role = S.Literals(["user", "assistant"]);
const isTurn = S.is(S.Struct({ id: S.String, role, text: S.String }));
const isChat = S.is(S.Struct({ id: S.String, title: S.String, provider: S.String }));
export const storedTurn = S.declare((value): value is ChatTurn => isTurn(value));
export const storedChat = S.declare((value): value is ChatRecord => isChat(value));
const turnRecord = S.StructWithRest(S.Struct({ turn: storedTurn }), [
  S.Record(recordKey, S.Unknown),
]);
const readTurns = S.decodeUnknownEffect(S.Array(S.Struct({ value: S.fromJsonString(turnRecord) })));
const readListing = S.decodeUnknownOption(S.fromJsonString(storedChat));
const readListed = S.decodeUnknownEffect(
  S.Array(
    S.Struct({
      value: S.String,
      last: S.NullOr(S.Union([S.Finite, S.FiniteFromString])).pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(null))),
      ),
    }),
  ),
);
const readMessages = S.decodeUnknownEffect(
  S.Array(S.Struct({ chat: S.String, key: S.String, role, text: S.String })),
);

const record = (id: string) => entry(chatKey(id), storedChat);

const device = Effect.map(deviceId, (id): Device => ({
  id,
  name: platform().deviceName ?? "This computer",
}));

/** While a turn streams, the account's other devices have it this often. */
const STREAMING_PUSH_MS = 300;

const canRead = Effect.fnUntraced(function* (owner?: string) {
  const active = activeAccountDataId();
  if (!active || (owner !== undefined && owner !== active) || !getOtterUser()) return false;
  return yield* ownsAccountData;
});

const requireOwner = Effect.fnUntraced(function* (owner: string) {
  if (!owner || typeof owner !== "string")
    return yield* Effect.fail(new Error("Reload Otter before changing chats."));
  if (!(yield* canRead(owner))) return yield* Effect.fail(new AccountChanged());
});

const turnsOf = Effect.fnUntraced(function* (chat: string) {
  const sql = yield* accountDb;
  const rows = yield* readTurns(
    yield* sql`SELECT value FROM agent_entries
      WHERE chat = ${chat} AND value IS NOT NULL ORDER BY position, key`,
  );
  return rows.map(({ value }) => value.turn);
});

/** Each with when its last message came, read in SQL: a turn can be large, and only its time is needed. */
export const listChats = (owner?: string) =>
  Effect.gen(function* () {
    if (!(yield* canRead(owner))) return { chats: [], device: yield* device };
    const sql = yield* accountDb;
    const rows = yield* readListed(
      yield* sql`
    SELECT c.value, (
      SELECT CASE WHEN json_valid(t.value) THEN coalesce(json_extract(t.value, '$.turn.finishedAt'), json_extract(t.value, '$.turn.startedAt')) END
      FROM agent_entries t WHERE t.chat = substr(c.key, 6) AND t.value IS NOT NULL
      ORDER BY t.position DESC, t.key DESC LIMIT 1
    ) AS last
    FROM agent_entries c
    WHERE c.key >= 'chat/' AND c.key < 'chat0' AND c.value IS NOT NULL ORDER BY c.updated DESC
  `,
    );
    const chats = rows.flatMap(({ value, last }): ChatListing[] => {
      const chat = readListing(value);
      if (Option.isNone(chat)) return [];
      return [{ ...chat.value, ...(last !== null && { lastMessageAt: last }) }];
    });
    return { chats, device: yield* device };
  }).pipe(undisturbed);

export const getChat = Effect.fnUntraced(function* (
  id: string,
  owner?: string,
): Effect.fn.Return<Chat | null, Error> {
  if (!(yield* canRead(owner))) return null;
  const chat = yield* record(id);
  return chat ? { ...chat, turns: yield* turnsOf(id) } : null;
}, undisturbed);

const SEARCH_LIMIT = 50;

/** Chats with a message holding every word of `query`, best first, each with its best message. */
export const searchChats = Effect.fnUntraced(function* (query: string, owner?: string) {
  const tokens = messageTokens(query);
  if (tokens.length === 0 || !(yield* canRead(owner))) return [];
  const sql = yield* accountDb;
  const rows = yield* readMessages(
    yield* sql`
    SELECT t.chat, t.key, t.role, t.text FROM agent_entries t
    JOIN agent_entries c ON c.key = 'chat/' || t.chat AND c.value IS NOT NULL
    WHERE t.chat IS NOT NULL AND t.value IS NOT NULL
    ORDER BY c.updated DESC, t.position DESC
  `,
  );
  const best = new Map<string, ChatMessageMatch & { quality: number; offset: number }>();
  for (const row of rows) {
    const { text, chat: id } = row;
    const match = matchMessage(text, tokens);
    if (!match || match.quality <= (best.get(id)?.quality ?? 0)) continue;
    best.set(id, {
      id,
      turnId: row.key.split("/").at(-1)!,
      role: row.role,
      snippet: messageSnippet(text, match.offset),
      ...match,
    });
  }
  return [...best.values()]
    .sort((a, b) => b.quality - a.quality)
    .slice(0, SEARCH_LIMIT)
    .map(({ quality: _quality, offset: _offset, ...match }) => match);
}, undisturbed);

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const startedHere = (provider: string) =>
  Effect.map(getProviderSettings, ({ agents }) => {
    const kind = agents.find((a) => a.id === provider)?.kind;
    return kind !== undefined && LOCAL_AGENT_KINDS.includes(kind);
  });

function changedFields(before: ChatRecord | undefined, next: ChatRecord): Partial<ChatRecord> {
  if (!before) return next;
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => !same(before[key as keyof ChatRecord], value)),
  );
}

type TurnChanges = Pick<ChatSave, "turns" | "turnIds" | "removed">;

const isOutdated = (before: ChatRecord, chat: ChatSave["chat"]) =>
  before.updatedAt > chat.updatedAt;

const recoverableTurns = Effect.fnUntraced(function* (
  before: ChatRecord,
  stored: ChatTurn[],
  { chat, turns, turnIds, removed }: ChatSave,
): Effect.fn.Return<TurnChanges, Error> {
  const outdated = isOutdated(before, chat);
  const storedById = new Map(stored.map((t) => [t.id, t]));

  const wasDeleted = (turn: ChatTurn) => entryRemoved(turnKey(chat.id, turn.id));
  const improves = (turn: ChatTurn, current: ChatTurn) => {
    if (outdated || same(current, turn)) return false;
    if (current.finishedAt !== undefined) return (turn.finishedAt ?? 0) > current.finishedAt;
    return before.updatedAt !== chat.updatedAt || !further(current, turn);
  };
  const recovered = yield* Effect.filter(turns, (turn) => {
    const current = storedById.get(turn.id);
    return current
      ? Effect.succeed(improves(turn, current))
      : Effect.map(wasDeleted(turn), (gone) => !gone);
  });

  const presentIds = [...storedById.keys(), ...recovered.map((t) => t.id)];
  if (outdated) return { turns: recovered, turnIds: presentIds, removed: [] };
  const present = new Set(presentIds);
  return { turns: recovered, turnIds: turnIds.filter((id) => present.has(id)), removed };
});

function turnMutations(
  chat: string,
  storedIds: string[],
  { turns, turnIds, removed: taken }: TurnChanges,
  recovering: boolean,
): AgentMutation[] {
  const order = new Set(turnIds);
  const gone = new Set(taken);
  const removed = storedIds.filter((id) => gone.has(id) && !order.has(id));
  const compared = recovering ? storedIds.filter((id) => order.has(id)) : storedIds;
  const reordered =
    compared.length !== turnIds.length || compared.some((id, i) => id !== turnIds[i]);
  if (turns.length === 0 && !reordered && removed.length === 0) return [];
  return [
    { op: "turns", chat, put: turns, order: turnIds, ...(removed.length > 0 && { removed }) },
  ];
}

export const saveChat = Effect.fnUntraced(
  function* (save: ChatSave, owner: string, recovering = false) {
    yield* requireOwner(owner);
    const { chat } = save;
    const before = yield* record(chat.id);
    if (before === null) return;
    const next: ChatRecord = {
      ...chat,
      device: chat.device ?? ((yield* startedHere(chat.provider)) ? yield* device : null),
    };
    const stored = before ? yield* turnsOf(chat.id) : [];
    const recovers = recovering && before;
    const fields = recovers && isOutdated(before, chat) ? {} : changedFields(before, next);
    const changes = recovers ? yield* recoverableTurns(before, stored, save) : save;
    const storedIds = stored.map((t) => t.id);
    yield* mutate(
      [
        ...(Object.keys(fields).length > 0
          ? [{ op: "chat.set" as const, chat: { ...fields, id: chat.id } }]
          : []),
        ...turnMutations(chat.id, storedIds, changes, recovering),
      ],
      save.settled ? 100 : STREAMING_PUSH_MS,
    );
  },
  undisturbed,
  Effect.uninterruptible,
);

/** The run a turn is of: an agent's own run (`a-run:<id>`) and the reply that started it (`a-<id>`) are one. */
const runOf = (turn: ChatTurn) =>
  turn.role === "assistant" ? turn.id.replace(/^a-/, "").replace(/^run:/, "") : null;

/** How far along a turn is: finished first, then the more it shows. */
const progress = (turn: ChatTurn) => [
  turn.finishedAt === undefined ? 0 : 1,
  turn.items?.length ?? 0,
  turn.text.length +
    (turn.items ?? []).reduce(
      (n, item) => n + (item.kind === "text" ? item.text.length : (item.output?.length ?? 0)),
      0,
    ),
];
const further = (a: ChatTurn, b: ChatTurn) => {
  const [x, y] = [progress(a), progress(b)];
  const i = x.findIndex((n, j) => n !== y[j]);
  return i >= 0 && x[i] > y[i];
};

/**
 * Moves a chat made for a session that had none here (a derived chat) into that session's chat
 * (`into`): what `from` holds that `into` doesn't (by turn, or by the run an agent's turn is of)
 * goes after `into`'s turns, and a run `from` has further along takes the place of `into`'s,
 * under `into`'s id; then `from` goes, in one write, so neither is lost if it fails. Its turns
 * another device wrote that this one hasn't heard of yet go into `into` too, on the relay.
 * Read and written in one go, it keeps whatever `into` has by then. Null when `from` is gone.
 */
export const adoptChat = Effect.fnUntraced(
  function* (fromId: string, intoId: string, owner: string) {
    yield* requireOwner(owner);
    const currentAccount = captureAccount();
    const into = yield* record(intoId);
    if (!into) return yield* Effect.fail(new Error(`No chat ${intoId} to move ${fromId} into.`));
    const from = yield* record(fromId);
    const kept = yield* turnsOf(intoId);
    if (!from) return { ...into, turns: kept };
    const ids = new Set(kept.map((t) => t.id));
    const runs = new Map<string, string>();
    for (const t of kept) {
      const run = runOf(t);
      if (run !== null) runs.set(run, t.id);
    }
    const merged = new Map<string, ChatTurn>();
    const moved = yield* turnsOf(fromId);
    const added = moved.filter((turn) => {
      const run = runOf(turn);
      const same = run === null ? undefined : runs.get(run);
      if (same !== undefined) {
        const current = merged.get(same) ?? kept.find((t) => t.id === same)!;
        if (turn.id !== same && further(turn, current)) merged.set(same, { ...turn, id: same });
        return false;
      }
      if (ids.has(turn.id)) return false;
      ids.add(turn.id);
      if (run !== null) runs.set(run, turn.id);
      return true;
    });
    const updatedAt = Math.max(into.updatedAt, from.updatedAt);
    const turns = [...kept.map((t) => merged.get(t.id) ?? t), ...added];
    const put = [...merged.values(), ...added];
    yield* mutate(
      [
        ...(updatedAt !== into.updatedAt
          ? [{ op: "chat.set" as const, chat: { id: intoId, updatedAt } }]
          : []),
        ...(put.length > 0
          ? [{ op: "turns" as const, chat: intoId, put, order: turns.map((t) => t.id) }]
          : []),
        {
          op: "chat.delete" as const,
          id: fromId,
          into: { chat: intoId, known: moved.map((t) => t.id) },
        },
      ],
      100,
    );
    if (!currentAccount()) return yield* Effect.fail(new AccountChanged());
    return { ...into, updatedAt, turns };
  },
  undisturbed,
  Effect.uninterruptible,
);

export const deleteChat = Effect.fnUntraced(
  function* (id: string, owner: string) {
    yield* requireOwner(owner);
    yield* mutate([{ op: "chat.delete", id }], 0);
  },
  undisturbed,
  Effect.uninterruptible,
);

/** Chats from before agents had ids name their kind ("openclaw"): they run on the account's agent of that kind. */
const relinkChats = Effect.fnUntraced(function* (): Effect.fn.Return<void, Error> {
  const owner = getOtterUser();
  if (!owner) return;
  const { agents } = yield* getProviderSettings;
  const ofKind = new Map<string, string>();
  for (const agent of agents) if (!ofKind.has(agent.kind)) ofKind.set(agent.kind, agent.id);
  const { chats } = yield* listChats();
  if (getOtterUser() !== owner) return;
  yield* mutate(
    chats.flatMap((chat) => {
      const provider = ofKind.get(chat.provider);
      return provider ? [{ op: "chat.set" as const, chat: { id: chat.id, provider } }] : [];
    }),
  );
});

export const followChats = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime();
  yield* subscribe(() =>
    onSynced(() => {
      run(
        relinkChats().pipe(
          Effect.catch((err) =>
            Effect.sync(() =>
              logger.failure("chats", "Couldn't move old chats to their agent", err),
            ),
          ),
          Effect.uninterruptible,
        ),
      );
    }),
  );
});
