import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { attempt } from "@otter/runtime/effects";
import * as S from "effect/Schema";
import { storedChat, storedTurn } from "./chats.ts";
import type { AgentMutation } from "@otter/contracts/agent-sync";

import { utf8Decode } from "@otter/shared/bytes";
import { captureBackend } from "@otter/runtime/cache";
import { registeredAgents } from "@otter/runtime/extensions";
import { logger } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";
import {
  accountDb,
  canImportLocalAgents,
  deviceId,
  finishLocalAgentImport,
  keepDeviceId,
  mutate,
  ownsAccountData,
  hasTable,
  undisturbed,
} from "@otter/runtime/identity/account-sync";
import { getOtterUser } from "@otter/runtime/identity/otter-account";
/**
 * Where this device kept agents and chats before the account kept them (agents.json, the `chats`
 * and `chat_turns` tables, the secrets that were its own): sent to the account once, whole. A chat
 * the account has newer keeps its own fields and takes the turns only this device had.
 */

const localAgent = S.Struct({
  id: S.String,
  kind: S.String,
  name: S.String.check(S.isMinLength(1)),
  avatar: S.optional(S.NullOr(S.String)),
  settings: S.optional(S.NullOr(S.Record(recordKey, S.Unknown))),
});
const localSettings = S.Struct({
  agents: S.Array(
    S.NullOr(localAgent).pipe(S.catchDecoding(() => Effect.succeed(Option.some(null)))),
  ).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some([]))),
    S.withDecodingDefaultType(Effect.sync(() => [])),
  ),
  selected: S.optional(
    S.NullishOr(S.String).pipe(S.catchDecoding(() => Effect.succeed(Option.some(null)))),
  ),
  removed: S.Array(
    S.NullOr(S.String).pipe(S.catchDecoding(() => Effect.succeed(Option.some(null)))),
  ).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some([]))),
    S.withDecodingDefaultType(Effect.sync(() => [])),
  ),
});
const localDevice = S.Struct({ id: S.optional(S.String) });
const readSettings = S.decodeUnknownEffect(S.fromJsonString(localSettings));
const readDevice = S.decodeUnknownEffect(
  S.Array(S.Struct({ value: S.fromJsonString(localDevice) })),
);
const readChats = S.decodeUnknownEffect(
  S.Array(S.Struct({ id: S.String, chat: S.fromJsonString(storedChat) })),
);
const readTurns = S.decodeUnknownEffect(S.Array(S.Struct({ turn: S.fromJsonString(storedTurn) })));

const AGENTS_FILE = "agents.json";

const agentMutations = Effect.fnUntraced(function* (
  stored: typeof localSettings.Type,
  current: () => boolean,
): Effect.fn.Return<AgentMutation[], Error> {
  const device = yield* deviceId;
  const mutations: AgentMutation[] = [];

  for (const [addedAt, agent] of stored.agents.entries()) {
    if (!agent) continue;
    const type = registeredAgents("all").get(agent.kind);
    const own = (type?.deviceFields ?? []) as readonly string[];
    const settings = Object.entries(agent.settings ?? {});
    mutations.push({
      op: "agent.set",
      id: agent.id,
      kind: agent.kind,
      name: agent.name,
      ...(agent.avatar && { avatar: agent.avatar }),
      settings: Object.fromEntries(settings.filter(([key]) => !own.includes(key))),
      addedAt,
    });
    const mine = Object.fromEntries(settings.filter(([key]) => own.includes(key)));
    if (Object.keys(mine).length > 0)
      mutations.push({ op: "agent.device", id: agent.id, device, settings: mine });
    for (const name of type?.secrets ?? []) {
      if (type?.deviceSecrets?.includes(name)) continue;
      const value = yield* attempt(() => platform().secrets.get(`agent:${agent.id}:${name}`)).pipe(
        Effect.catch(() => Effect.succeed(null)),
      );
      if (!current()) return [];
      if (value) mutations.push({ op: "secret.set", agent: agent.id, name, value });
    }
  }
  for (const id of stored.removed)
    if (typeof id === "string") mutations.push({ op: "agent.remove", id });
  if (typeof stored.selected === "string") mutations.push({ op: "select", id: stored.selected });
  return mutations;
});

const chatMutations = Effect.gen(function* () {
  if (!(yield* hasTable("chats")) || !(yield* hasTable("chat_turns"))) return [];
  const sql = yield* accountDb;
  const mutations: AgentMutation[] = [];
  for (const { id, chat } of yield* readChats(yield* sql`SELECT id, chat FROM chats`)) {
    const rows = yield* readTurns(
      yield* sql`SELECT turn FROM chat_turns WHERE chatId = ${id} ORDER BY position`,
    );
    const turns = rows.map(({ turn }) => turn);
    mutations.push({ op: "chat.set", chat, ifNewer: true });
    mutations.push({
      op: "turns",
      chat: id,
      put: turns,
      order: turns.map((t) => t.id),
      imported: true,
    });
  }
  return mutations;
});

export const importLocalAgentData = Effect.fnUntraced(function* (): Effect.fn.Return<void, Error> {
  const active = captureBackend();
  const owner = getOtterUser();
  const current = () => active() && owner === getOtterUser();
  if (!current() || !((yield* ownsAccountData) && (yield* canImportLocalAgents))) return;
  const sql = yield* accountDb;
  const file = yield* attempt(() => platform().files.read(AGENTS_FILE));
  if (!current()) return;
  if (!file && !(yield* hasTable("chats"))) return yield* finishLocalAgentImport;
  const stored = file && (yield* readSettings(utf8Decode(file)));
  if (yield* hasTable("chat_state")) {
    const [saved] = yield* readDevice(
      yield* sql`SELECT value FROM chat_state WHERE key = 'device'`,
    );
    if (saved?.value.id !== undefined) yield* keepDeviceId(saved.value.id);
  }
  const agents = stored ? yield* agentMutations(stored, current) : [];
  if (!current()) return;
  const mutations = [...agents, ...(yield* chatMutations)];
  if (!current()) return;
  logger.info("agent-sync", "Sending this device's agents and chats to the account", {
    mutations: mutations.length,
  });
  yield* mutate(mutations).pipe(Effect.uninterruptible);
  if (!current()) return;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DROP TABLE IF EXISTS chat_turns`;
      yield* sql`DROP TABLE IF EXISTS chats`;
      yield* sql`DROP TABLE IF EXISTS chat_state`;
    }),
  );
  yield* attempt(() => platform().files.remove(AGENTS_FILE));
  if (current()) yield* finishLocalAgentImport;
}, undisturbed);
