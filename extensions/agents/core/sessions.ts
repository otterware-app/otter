import { getProviderSettings } from "./settings.ts";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { broadcast } from "@otter/runtime/events";
import {
  type AgentId,
  type ChatSession,
  type BrowserInput,
  type BrowserViewRequest,
  type ChatSessionMessage,
  type ForkPoint,
  type RelatedSession,
  type WatchedSession,
  type Skill,
} from "@otter/contracts/agent-provider";
import { settingsOf, instance, runnable, agentOf } from "./providers.ts";

export const watchSessions = Effect.fnUntraced(function* (
  id: AgentId,
  sessions: WatchedSession[],
): Effect.fn.Return<void, Error> {
  const { provider, settings, current } = yield* agentOf(id);
  if (!current() || !provider.watch || !settings.enabled) return;
  yield* evaluate(() =>
    provider.watch!(
      settings,
      sessions,
      (run) => {
        if (current()) broadcast("agent:runStarted", { provider: id, ...run });
      },
      (sessionId, cursor, title) => {
        if (current()) broadcast("agent:sessionRead", { provider: id, sessionId, cursor, title });
      },
      (work) => {
        if (current()) broadcast("agent:backgroundWork", { provider: id, work });
      },
    ),
  );
});

export const agentDelivered = (sessionKey?: string, kind?: string) =>
  Effect.flatMap(getProviderSettings, (all) =>
    evaluate(() => {
      for (const { entry, type } of runnable(all)) {
        const provider = instance(entry, type);
        const settings = settingsOf(type, entry);
        if (provider.delivered && settings.enabled) provider.delivered(settings, sessionKey, kind);
      }
    }),
  );

export const listSkills = Effect.fnUntraced(function* (
  id: AgentId,
): Effect.fn.Return<Skill[], Error> {
  const { provider, settings } = yield* agentOf(id);
  return yield* provider.listSkills(settings);
});

export const listSessions = Effect.fnUntraced(function* (
  id: AgentId,
  limit: number,
  everywhere = false,
): Effect.fn.Return<ChatSession[], Error> {
  const { provider, settings } = yield* agentOf(id);
  return yield* provider.listSessions(settings, Math.min(Math.max(limit, 1), 200), everywhere);
});

/** Null when its agent keeps no such thing. */
export const relatedSessions = Effect.fnUntraced(function* (
  id: AgentId,
  sessionId: string,
): Effect.fn.Return<RelatedSession[] | null, Error> {
  const { provider, settings } = yield* agentOf(id);
  return provider.relatedSessions ? yield* provider.relatedSessions(settings, sessionId) : null;
});

export const readSession = Effect.fnUntraced(function* (
  id: AgentId,
  sessionId: string,
): Effect.fn.Return<ChatSessionMessage[], Error> {
  const { provider, settings } = yield* agentOf(id);
  return yield* provider.readSession(settings, sessionId);
});

export const deleteSession = Effect.fnUntraced(function* (
  id: AgentId,
  sessionId: string,
): Effect.fn.Return<void, Error> {
  const { provider, settings } = yield* agentOf(id);
  yield* Effect.uninterruptible(provider.deleteSession(settings, sessionId));
});

export const forkSession = Effect.fnUntraced(function* (
  id: AgentId,
  sessionId: string,
  before?: ForkPoint,
) {
  const { provider, settings, entry } = yield* agentOf(id);
  if (!provider.fork) return yield* Effect.fail(new Error(`${entry.name} chats can't be forked.`));
  return yield* Effect.uninterruptible(provider.fork(settings, sessionId, before));
});

export const retitleSession = Effect.fnUntraced(function* (
  id: AgentId,
  sessionId: string,
  name: { title: string } | { message: string },
): Effect.fn.Return<string | null, Error> {
  const { provider, settings, entry } = yield* agentOf(id);
  if (!provider.retitle)
    return yield* Effect.fail(new Error(`${entry.name} chats can't be retitled.`));
  return yield* Effect.uninterruptible(provider.retitle(settings, sessionId, name));
});

export const browserView = Effect.fnUntraced(function* (
  id: AgentId,
  sessionId: string,
  request: BrowserViewRequest,
) {
  const { provider, settings } = yield* agentOf(id);
  if (!provider.browserView) return null;
  return yield* provider.browserView(settings, sessionId, request);
});

export const browserInput = Effect.fnUntraced(function* (id: AgentId, input: BrowserInput) {
  const { provider, settings, entry } = yield* agentOf(id);
  if (!provider.browserInput)
    return yield* Effect.fail(new Error(`${entry.name}'s browser can't be controlled.`));
  yield* Effect.uninterruptible(provider.browserInput(settings, input));
});

export const browserEvents = Effect.fnUntraced(function* (
  id: AgentId,
  request: { targetId: string; profile?: string; since?: number; run?: string; waitMs: number },
) {
  const { provider, settings } = yield* agentOf(id);
  if (!provider.browserEvents) return null;
  return yield* provider.browserEvents(settings, request);
});

export const browserUpload = Effect.fnUntraced(function* (
  id: AgentId,
  upload: { targetId: string; profile?: string; files: { name: string; data: string }[] },
) {
  const { provider, settings, entry } = yield* agentOf(id);
  if (!provider.browserUpload)
    return yield* Effect.fail(new Error(`${entry.name}'s browser can't take files.`));
  yield* Effect.uninterruptible(provider.browserUpload(settings, upload));
});

const talker = Effect.fnUntraced(function* (id: AgentId) {
  const { provider, settings, entry, current } = yield* agentOf(id);
  if (!provider.talk) return yield* Effect.fail(new Error(`You can't talk with ${entry.name}.`));
  return { talk: provider.talk, settings, current };
});

export const talkStart = Effect.fnUntraced(function* (id: AgentId, sessionId: string | undefined) {
  const { talk, settings, current } = yield* talker(id);
  if (!current()) return yield* Effect.fail(new Error("The Otter account changed."));
  return yield* Effect.uninterruptible(
    talk.start(settings, sessionId, (event) => {
      if (current()) broadcast("agent:talkEvent", event);
    }),
  );
});

export const talkAudio = Effect.fnUntraced(function* (id: AgentId, talkId: string, audio: string) {
  const { talk } = yield* talker(id);
  return yield* Effect.uninterruptible(talk.audio(talkId, audio));
});

export const talkPlayed = Effect.fnUntraced(function* (id: AgentId, talkId: string, mark: string) {
  const { talk } = yield* talker(id);
  return yield* Effect.uninterruptible(talk.played(talkId, mark));
});

export const talkEnd = Effect.fnUntraced(function* (id: AgentId, talkId: string) {
  const { talk } = yield* talker(id);
  return yield* Effect.uninterruptible(talk.end(talkId));
});

export const readFile = Effect.fnUntraced(function* (id: AgentId, sessionId: string, href: string) {
  const { provider, settings, entry } = yield* agentOf(id);
  if (!provider.readFile)
    return yield* Effect.fail(
      new Error(
        `${entry.name} hasn't made this file available. Ask it to attach the image directly.`,
      ),
    );
  return yield* provider.readFile(settings, sessionId, href);
});
