import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/runtime/effects";
import { z } from "zod";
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
} from "@otter/runtime/identity/account-sync";
import { getProviderSettings } from "./settings.ts";
import { logger } from "@otter/runtime/logger";
import { getOtterUser } from "@otter/runtime/identity/otter-account";

export { CHATS_CHANGED } from "@otter/runtime/identity/account-sync";

const target = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["thread", "draft", "label"]), id: z.string(), accountId: z.string() }),
  z.object({ kind: z.literal("theme"), id: z.string() }),
  z.object({
    kind: z.literal("event"),
    id: z.string(),
    accountId: z.string(),
    url: z.string().nullable(),
  }),
]);
const optionalText = z.string().optional();
export const storedTurn = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  items: z
    .array(
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("text"), id: optionalText, text: z.string() }),
        z.object({
          kind: z.literal("step"),
          id: optionalText,
          output: optionalText,
          step: z.object({
            kind: z.enum(["command", "read", "edit", "search", "web", "skill", "tool"]),
            title: z.string(),
            detail: optionalText,
            source: optionalText,
            compaction: z.literal(true).optional(),
          }),
        }),
      ]),
    )
    .optional(),
  changes: z
    .array(
      z.object({
        title: z.string(),
        action: z.enum(["created", "updated", "deleted", "trashed", "restored"]),
        target,
      }),
    )
    .optional(),
  context: z
    .object({
      subjects: z.array(z.string()),
      count: z.number(),
      kind: z.enum(["draft", "sent", "mail", "mixed", "quote"]),
      items: z.array(z.object({ title: z.string(), target })).optional(),
    })
    .optional(),
  skill: optionalText,
  intent: z.enum(["queued", "steer", "promoted"]).optional(),
  attachments: z
    .array(
      z.object({
        id: optionalText,
        name: z.string(),
        kind: z.enum(["image", "file"]),
        size: z.number(),
        thumb: optionalText,
      }),
    )
    .optional(),
  citations: z.array(z.object({ text: z.string(), comment: optionalText })).optional(),
  error: optionalText,
  forked: z.boolean().optional(),
  spoken: z.literal(true).optional(),
  delivered: z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("automation"),
        jobId: optionalText,
        name: optionalText,
        schedule: optionalText,
      }),
      z.object({ kind: z.literal("message"), from: optionalText }),
    ])
    .optional(),
  startedAt: z.number().optional(),
  finishedAt: z.number().optional(),
});
const turnRecord = z.object({ turn: storedTurn });
export const storedChat = z.object({
  id: z.string(),
  title: z.string(),
  provider: z.string(),
  sessionId: z.string().nullable().default(null),
  sessionOwned: z.boolean().default(false),
  lastResponseId: z.string().nullable().default(null),
  device: z.object({ id: z.string(), name: z.string() }).nullable().default(null),
  createdAt: z.number(),
  updatedAt: z.number().catch(0),
  snoozedUntil: z.number().nullish(),
  settledAt: z.number().nullish(),
  pinnedAt: z.number().nullish(),
  returnedAt: z.number().nullish(),
  tabs: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        addedAt: z.number(),
        made: z.boolean().optional(),
        closedAt: z.number().nullish(),
        ref: z.discriminatedUnion("kind", [
          z.object({ kind: z.enum(["thread", "draft"]), id: z.string(), accountId: z.string() }),
          z.object({ kind: z.literal("page"), url: z.string() }),
          z.object({ kind: z.literal("file"), href: z.string() }),
        ]),
      }),
    )
    .default([]),
  cursor: z.string().nullish(),
});
function record(id: string) {
  const value = entry<unknown>(chatKey(id));
  return value == null ? value : storedChat.parse(value);
}

const device = (): Device => ({
  id: deviceId(),
  name: platform().deviceName ?? "This computer",
});

/** While a turn streams, the account's other devices have it this often. */
const STREAMING_PUSH_MS = 300;

function canRead(owner?: string): boolean {
  const active = activeAccountDataId();
  return Boolean(
    active && (owner === undefined || owner === active) && getOtterUser() && ownsAccountData(),
  );
}

function requireOwner(owner: string): void {
  if (!owner || typeof owner !== "string") throw new Error("Reload Otter before changing chats.");
  if (!canRead(owner)) throw new AccountChanged();
}

function turnsOf(chat: string): ChatTurn[] {
  return accountDb()
    .prepare(
      "SELECT value FROM agent_entries WHERE chat = ? AND value IS NOT NULL ORDER BY position, key",
    )
    .all(chat)
    .map((row) => turnRecord.parse(JSON.parse(String(row.value))).turn);
}

/** Each with when its last message came, read in SQL: a turn can be large, and only its time is needed. */
export const listChats = (
  owner?: string,
): Effect.Effect<{ chats: ChatListing[]; device: Device }, Error> =>
  evaluate(() => {
    if (!canRead(owner)) return { chats: [], device: device() };
    const chats = accountDb()
      .prepare(
        `SELECT c.value, (
         SELECT coalesce(json_extract(t.value, '$.turn.finishedAt'), json_extract(t.value, '$.turn.startedAt'))
         FROM agent_entries t WHERE t.chat = substr(c.key, 6) AND t.value IS NOT NULL
         ORDER BY t.position DESC, t.key DESC LIMIT 1
       ) AS last
       FROM agent_entries c
       WHERE c.key >= 'chat/' AND c.key < 'chat0' AND c.value IS NOT NULL ORDER BY c.updated DESC`,
      )
      .all()
      .map((row) => ({
        ...storedChat.parse(JSON.parse(String(row.value))),
        ...(row.last != null && { lastMessageAt: Number(row.last) }),
      }));
    return { chats, device: device() };
  });

export const getChat = (id: string, owner?: string): Effect.Effect<Chat | null, Error> =>
  evaluate(() => {
    if (!canRead(owner)) return null;
    const chat = record(id);
    return chat ? { ...chat, turns: turnsOf(id) } : null;
  });

const SEARCH_LIMIT = 50;

/** Chats with a message holding every word of `query`, best first, each with its best message. */
export const searchChats = (
  query: string,
  owner?: string,
): Effect.Effect<ChatMessageMatch[], Error> =>
  evaluate(() => {
    const tokens = messageTokens(query);
    if (tokens.length === 0 || !canRead(owner)) return [];
    const rows = accountDb()
      .prepare(
        `SELECT t.chat, t.key, t.role, t.text FROM agent_entries t
       JOIN agent_entries c ON c.key = 'chat/' || t.chat AND c.value IS NOT NULL
       WHERE t.chat IS NOT NULL AND t.value IS NOT NULL
       ORDER BY c.updated DESC, t.position DESC`,
      )
      .all();
    const best = new Map<string, ChatMessageMatch & { quality: number; offset: number }>();
    for (const row of rows) {
      const text = String(row.text);
      const match = matchMessage(text, tokens);
      const id = String(row.chat);
      if (!match || match.quality <= (best.get(id)?.quality ?? 0)) continue;
      best.set(id, {
        id,
        turnId: String(row.key).split("/").at(-1)!,
        role: storedTurn.shape.role.parse(row.role),
        snippet: messageSnippet(text, match.offset),
        ...match,
      });
    }
    return [...best.values()]
      .sort((a, b) => b.quality - a.quality)
      .slice(0, SEARCH_LIMIT)
      .map(({ quality: _quality, offset: _offset, ...match }) => match);
  });

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function startedHere(provider: string): boolean {
  const kind = getProviderSettings().agents.find((a) => a.id === provider)?.kind;
  return kind !== undefined && LOCAL_AGENT_KINDS.includes(kind);
}

function changedFields(before: ChatRecord | undefined, next: ChatRecord): Partial<ChatRecord> {
  if (!before) return next;
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => !same(before[key as keyof ChatRecord], value)),
  );
}

type TurnChanges = Pick<ChatSave, "turns" | "turnIds" | "removed">;

const isOutdated = (before: ChatRecord, chat: ChatSave["chat"]) =>
  before.updatedAt > chat.updatedAt;

function recoverableTurns(
  before: ChatRecord,
  stored: ChatTurn[],
  { chat, turns, turnIds, removed }: ChatSave,
): TurnChanges {
  const outdated = isOutdated(before, chat);
  const storedById = new Map(stored.map((t) => [t.id, t]));

  const wasDeleted = (turn: ChatTurn) => entry(turnKey(chat.id, turn.id)) === null;
  const improves = (turn: ChatTurn, current: ChatTurn) => {
    if (outdated || same(current, turn)) return false;
    if (current.finishedAt !== undefined) return (turn.finishedAt ?? 0) > current.finishedAt;
    return before.updatedAt !== chat.updatedAt || !further(current, turn);
  };
  const recovered = turns.filter((turn) => {
    const current = storedById.get(turn.id);
    return current ? improves(turn, current) : !wasDeleted(turn);
  });

  const presentIds = [...storedById.keys(), ...recovered.map((t) => t.id)];
  if (outdated) return { turns: recovered, turnIds: presentIds, removed: [] };
  const present = new Set(presentIds);
  return { turns: recovered, turnIds: turnIds.filter((id) => present.has(id)), removed };
}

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

export const saveChat = (
  save: ChatSave,
  owner: string,
  recovering = false,
): Effect.Effect<void, Error> =>
  evaluate(() => {
    requireOwner(owner);
    const { chat } = save;
    const before = record(chat.id);
    if (before === null) return Effect.void;
    const next: ChatRecord = {
      ...chat,
      device: chat.device ?? (startedHere(chat.provider) ? device() : null),
    };
    const stored = before ? turnsOf(chat.id) : [];
    const recovers = recovering && before;
    const fields = recovers && isOutdated(before, chat) ? {} : changedFields(before, next);
    const changes = recovers ? recoverableTurns(before, stored, save) : save;
    const storedIds = stored.map((t) => t.id);
    return attempt(() =>
      mutate(
        [
          ...(Object.keys(fields).length > 0
            ? [{ op: "chat.set" as const, chat: { ...fields, id: chat.id } }]
            : []),
          ...turnMutations(chat.id, storedIds, changes, recovering),
        ],
        save.settled ? 100 : STREAMING_PUSH_MS,
      ),
    );
  }).pipe(Effect.flatten, Effect.uninterruptible);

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
export const adoptChat = (
  fromId: string,
  intoId: string,
  owner: string,
): Effect.Effect<Chat | null, Error> =>
  evaluate(() => {
    requireOwner(owner);
    const currentAccount = captureAccount();
    const into = record(intoId);
    if (!into) throw new Error(`No chat ${intoId} to move ${fromId} into.`);
    const from = record(fromId);
    const kept = turnsOf(intoId);
    if (!from) return Effect.succeed({ ...into, turns: kept });
    const ids = new Set(kept.map((t) => t.id));
    const runs = new Map<string, string>();
    for (const t of kept) {
      const run = runOf(t);
      if (run !== null) runs.set(run, t.id);
    }
    const merged = new Map<string, ChatTurn>();
    const moved = turnsOf(fromId);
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
    return attempt(() =>
      mutate(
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
      ),
    ).pipe(
      Effect.flatMap(() =>
        evaluate(() => {
          if (!currentAccount()) throw new AccountChanged();
          return { ...into, updatedAt, turns };
        }),
      ),
    );
  }).pipe(Effect.flatten, Effect.uninterruptible);

export const deleteChat = (id: string, owner: string): Effect.Effect<void, Error> =>
  evaluate(() => {
    requireOwner(owner);
    return attempt(() => mutate([{ op: "chat.delete", id }], 0));
  }).pipe(Effect.flatten, Effect.uninterruptible);

/** Chats from before agents had ids name their kind ("openclaw"): they run on the account's agent of that kind. */
const relinkChats = Effect.fnUntraced(function* (): Effect.fn.Return<void, Error> {
  const owner = getOtterUser();
  if (!owner) return;
  const { agents } = yield* evaluate(getProviderSettings);
  const ofKind = new Map<string, string>();
  for (const agent of agents) if (!ofKind.has(agent.kind)) ofKind.set(agent.kind, agent.id);
  const { chats } = yield* listChats();
  if (getOtterUser() !== owner) return;
  yield* attempt(() =>
    mutate(
      chats.flatMap((chat) => {
        const provider = ofKind.get(chat.provider);
        return provider ? [{ op: "chat.set" as const, chat: { id: chat.id, provider } }] : [];
      }),
    ),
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
