import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/runtime/effects";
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
  transaction,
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
const readDevice = S.decodeUnknownSync(S.fromJsonString(localDevice));
const readChat = S.decodeUnknownSync(S.fromJsonString(storedChat));
const readTurn = S.decodeUnknownSync(S.fromJsonString(storedTurn));

const AGENTS_FILE = "agents.json";

const hasTable = (name: string) =>
  accountDb().prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
  undefined;

const agentMutations = Effect.fnUntraced(function* (
  stored: typeof localSettings.Type,
  current: () => boolean,
): Effect.fn.Return<AgentMutation[], Error> {
  const device = yield* evaluate(deviceId);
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

function chatMutations(): AgentMutation[] {
  if (!hasTable("chats") || !hasTable("chat_turns")) return [];
  const db = accountDb();
  const mutations: AgentMutation[] = [];
  for (const row of db.prepare("SELECT id, chat FROM chats").all()) {
    const id = String(row.id);
    const chat = readChat(String(row.chat));
    const turns = db
      .prepare("SELECT turn FROM chat_turns WHERE chatId = ? ORDER BY position")
      .all(id)
      .map((t) => readTurn(String(t.turn)));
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
}

export const importLocalAgentData = Effect.fnUntraced(function* (): Effect.fn.Return<void, Error> {
  const active = captureBackend();
  const owner = getOtterUser();
  const current = () => active() && owner === getOtterUser();
  if (!current() || !(yield* evaluate(() => ownsAccountData() && canImportLocalAgents()))) return;
  const db = yield* evaluate(accountDb);
  const file = yield* attempt(() => platform().files.read(AGENTS_FILE));
  if (!current()) return;
  if (!file && !(yield* evaluate(() => hasTable("chats"))))
    return yield* evaluate(finishLocalAgentImport);
  const stored = file && (yield* readSettings(utf8Decode(file)));
  yield* evaluate(() => {
    if (!hasTable("chat_state")) return;
    const saved = db.prepare("SELECT value FROM chat_state WHERE key = 'device'").get();
    const id = saved && readDevice(String(saved.value)).id;
    if (typeof id === "string") keepDeviceId(id);
  });
  const agents = stored ? yield* agentMutations(stored, current) : [];
  if (!current()) return;
  const mutations = [...agents, ...(yield* evaluate(chatMutations))];
  logger.info("agent-sync", "Sending this device's agents and chats to the account", {
    mutations: mutations.length,
  });
  yield* mutate(mutations).pipe(Effect.uninterruptible);
  if (!current()) return;
  yield* evaluate(() =>
    transaction(db, () =>
      db.exec(
        "DROP TABLE IF EXISTS chat_turns; DROP TABLE IF EXISTS chats; DROP TABLE IF EXISTS chat_state;",
      ),
    ),
  );
  yield* attempt(() => platform().files.remove(AGENTS_FILE));
  if (current()) yield* evaluate(finishLocalAgentImport);
});
