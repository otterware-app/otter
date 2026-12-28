import type { WatchedSession } from "@otter/contracts/agent-provider";

import * as sessions from "../sessions.ts";
import {
  validated,
  command,
  providerOf,
  required,
  sessionIdOf,
  text,
  type AgentHandlers,
} from "./input.ts";

function watched(sessions: WatchedSession[]): WatchedSession[] {
  if (!Array.isArray(sessions)) throw new Error("A list of sessions is required.");
  return Array.from(sessions, (session) => {
    const id = required(session?.id, "A session id is required.");
    const { since, cursor } = session;
    if (!Number.isFinite(since) || since < 0) throw new Error("Invalid session timestamp.");
    if (cursor !== undefined && typeof cursor !== "string")
      throw new Error("Invalid session cursor.");
    return { id, since, ...(cursor ? { cursor } : {}) };
  });
}

const talkId = (value: unknown) => required(value, "A call id is required.");

export const sessionOperations = {
  watch: (p) => command(() => sessions.watchSessions(providerOf(p), watched(p.sessions))),
  delivered: (p) =>
    command(() =>
      sessions.agentDelivered(
        required(p?.sessionKey, "A session key is required."),
        text(p?.kind) || undefined,
      ),
    ),
  skills: (p) => validated(() => sessions.listSkills(providerOf(p))),
  sessions: (p) =>
    validated(() =>
      sessions.listSessions(
        providerOf(p),
        Number.isFinite(p.limit) ? Math.trunc(p.limit) : 40,
        p.everywhere === true,
      ),
    ),
  relatedSessions: (p) => validated(() => sessions.relatedSessions(providerOf(p), sessionIdOf(p))),
  sessionMessages: (p) => validated(() => sessions.readSession(providerOf(p), sessionIdOf(p))),
  deleteSession: (p) => command(() => sessions.deleteSession(providerOf(p), sessionIdOf(p))),
  // An image in a new chat may arrive before the first session id.
  readFile: (p) =>
    validated(() =>
      sessions.readFile(
        providerOf(p),
        text(p.sessionId),
        required(p.href, "A file link is required."),
      ),
    ),
  fork: (p) =>
    validated(() => {
      const provider = providerOf(p);
      const sessionId = sessionIdOf(p);
      const before = p.before;
      if (before === undefined) return sessions.forkSession(provider, sessionId);
      if (!Number.isSafeInteger(before?.fromEnd) || before.fromEnd < 0)
        throw new Error("Invalid fork point.");
      return sessions.forkSession(provider, sessionId, {
        requestId: text(before.requestId) || undefined,
        fromEnd: before.fromEnd,
      });
    }),
  retitle: (p) =>
    validated(() => {
      const provider = providerOf(p);
      const sessionId = sessionIdOf(p);
      const title = "title" in p ? text(p.title) : "";
      const message = "message" in p ? text(p.message) : "";
      if (!title && !message) throw new Error("A title or a message is required.");
      return sessions.retitleSession(provider, sessionId, title ? { title } : { message });
    }),
  talkStart: (p) =>
    validated(() => sessions.talkStart(providerOf(p), text(p.sessionId) || undefined)),
  talkAudio: (p) =>
    command(() =>
      sessions.talkAudio(providerOf(p), talkId(p.talkId), required(p.audio, "Audio is required.")),
    ),
  talkPlayed: (p) =>
    command(() =>
      sessions.talkPlayed(
        providerOf(p),
        talkId(p.talkId),
        required(p.mark, "An audio mark is required."),
      ),
    ),
  talkEnd: (p) => command(() => sessions.talkEnd(providerOf(p), talkId(p.talkId))),
} satisfies AgentHandlers;
