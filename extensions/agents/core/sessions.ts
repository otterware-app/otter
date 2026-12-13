import { broadcast } from "@otter/runtime/events";
import {
  type AgentId,
  type ChatSession,
  type BrowserInput,
  type BrowserViewRequest,
  type ChatSessionMessage,
  type ForkPoint,
  type WatchedSession,
  type Skill,
} from "@otter/contracts/agent-provider";
import { settingsOf, instance, runnable, agentOf } from "./providers.ts";

export async function watchSessions(id: AgentId, sessions: WatchedSession[]): Promise<void> {
  const { provider, settings, current } = await agentOf(id);
  if (!current() || !provider.watch || !settings.enabled) return;
  provider.watch(
    settings,
    sessions,
    (run) => {
      if (current()) broadcast("agent:runStarted", { provider: id, ...run });
    },
    (sessionId, cursor) => {
      if (current()) broadcast("agent:sessionRead", { provider: id, sessionId, cursor });
    },
  );
}

/** An agent's gateway delivered something to Otter: the agents that watch catch up on it. */
export async function agentDelivered(sessionKey?: string, kind?: string): Promise<void> {
  for (const { entry, type } of runnable()) {
    const provider = instance(entry, type);
    const settings = settingsOf(type, entry);
    if (provider.delivered && settings.enabled) provider.delivered(settings, sessionKey, kind);
  }
}

export async function listSkills(id: AgentId): Promise<Skill[]> {
  const { provider, settings } = await agentOf(id);
  return provider.listSkills(settings);
}

export async function listSessions(
  id: AgentId,
  limit: number,
  everywhere = false,
): Promise<ChatSession[]> {
  const { provider, settings } = await agentOf(id);
  return provider.listSessions(settings, Math.min(Math.max(limit, 1), 200), everywhere);
}

export async function readSession(id: AgentId, sessionId: string): Promise<ChatSessionMessage[]> {
  const { provider, settings } = await agentOf(id);
  return provider.readSession(settings, sessionId);
}

export async function deleteSession(id: AgentId, sessionId: string): Promise<void> {
  const { provider, settings } = await agentOf(id);
  await provider.deleteSession(settings, sessionId);
}

export async function forkSession(id: AgentId, sessionId: string, before?: ForkPoint) {
  const { provider, settings, entry } = await agentOf(id);
  if (!provider.fork) throw new Error(`${entry.name} chats can't be forked.`);
  return provider.fork(settings, sessionId, before);
}

export async function retitleSession(
  id: AgentId,
  sessionId: string,
  name: { title: string } | { message: string },
): Promise<string | null> {
  const { provider, settings, entry } = await agentOf(id);
  if (!provider.retitle) throw new Error(`${entry.name} chats can't be retitled.`);
  return provider.retitle(settings, sessionId, name);
}

export async function browserView(id: AgentId, sessionId: string, request: BrowserViewRequest) {
  const { provider, settings } = await agentOf(id);
  if (!provider.browserView) return null;
  return provider.browserView(settings, sessionId, request);
}

export async function browserInput(id: AgentId, input: BrowserInput) {
  const { provider, settings, entry } = await agentOf(id);
  if (!provider.browserInput) throw new Error(`${entry.name}'s browser can't be controlled.`);
  await provider.browserInput(settings, input);
}

export async function browserEvents(
  id: AgentId,
  request: { targetId: string; profile?: string; since?: number; run?: string; waitMs: number },
) {
  const { provider, settings } = await agentOf(id);
  if (!provider.browserEvents) return null;
  return provider.browserEvents(settings, request);
}

export async function browserUpload(
  id: AgentId,
  upload: { targetId: string; profile?: string; files: { name: string; data: string }[] },
) {
  const { provider, settings, entry } = await agentOf(id);
  if (!provider.browserUpload) throw new Error(`${entry.name}'s browser can't take files.`);
  await provider.browserUpload(settings, upload);
}

async function talker(id: AgentId) {
  const { provider, settings, entry, current } = await agentOf(id);
  if (!provider.talk) throw new Error(`You can't talk with ${entry.name}.`);
  return { talk: provider.talk, settings, current };
}

/** Its events go to every window as `agent:talkEvent`; the one that started it plays them. */
export async function talkStart(id: AgentId, sessionId: string | undefined) {
  const { talk, settings, current } = await talker(id);
  if (!current()) throw new Error("The Otter account changed.");
  return talk.start(settings, sessionId, (event) => {
    if (current()) broadcast("agent:talkEvent", event);
  });
}

export const talkAudio = async (id: AgentId, talkId: string, audio: string) =>
  (await talker(id)).talk.audio(talkId, audio);

export const talkPlayed = async (id: AgentId, talkId: string, mark: string) =>
  (await talker(id)).talk.played(talkId, mark);

export const talkEnd = async (id: AgentId, talkId: string) => (await talker(id)).talk.end(talkId);

export async function readFile(id: AgentId, sessionId: string, href: string) {
  const { provider, settings, entry } = await agentOf(id);
  if (!provider.readFile)
    throw new Error(
      `${entry.name} hasn't made this file available. Ask it to attach the image directly.`,
    );
  return provider.readFile(settings, sessionId, href);
}
