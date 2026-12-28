import { useQuery } from "@tanstack/react-query";
import { isProviderUsable, useAgentProviders } from "./agent-providers.ts";
import { agentApi, type RelatedSession } from "./api.ts";
import { useChats, type Conversation } from "./chat-state.ts";

/** As many as an agent is asked for: those already here are left out after. */
const MOST_SESSIONS = 200;

/** The sessions the agents keep that aren't chats here, by agent, as searched. */
export function useAgentSessions(query: string, everywhere: boolean) {
  const usable = (useAgentProviders().data?.providers ?? []).filter(isProviderUsable);
  const ownerId = useChats((s) => s.owner?.id);
  const conversations = useChats((s) => s.conversations);
  const sessions = useQuery({
    enabled: Boolean(ownerId),
    queryKey: ["agent-sessions", ownerId, usable.map((p) => p.id), everywhere],
    queryFn: () =>
      Promise.all(
        usable.map(async ({ id, name }) => ({
          id,
          name,
          sessions: await agentApi.sessions(id, MOST_SESSIONS, everywhere).catch(() => null),
        })),
      ),
  });
  const needle = query.trim().toLowerCase();
  const sections = usable.flatMap((agent) => {
    const known = new Set(
      conversations.filter((c) => c.provider === agent.id).map((c) => c.sessionId),
    );
    const data = (sessions.data?.find(({ id }) => id === agent.id)?.sessions ?? []).filter(
      (s) =>
        !known.has(s.id) &&
        (!needle || (s.title ?? s.preview ?? "").toLowerCase().includes(needle)),
    );
    return data.length > 0 ? [{ agent, data }] : [];
  });
  return {
    sections,
    pending: sessions.isPending,
    /** The agents that couldn't say, by name. */
    failed: (sessions.data ?? []).flatMap((agent) => (agent.sessions ? [] : [agent.name])),
    /** Some agent leaves out sessions from elsewhere unless asked. */
    hasMore: usable.some((p) => p.otherSessions),
  };
}

const CHECK_WORKING_MS = 10_000;

/** The chats that started this one and that it started, as the agent has them now. */
export function useRelatedSessions({ id, provider, sessionId }: Conversation): RelatedSession[] {
  const ownerId = useChats((s) => s.owner?.id);
  const running = useChats((s) => Boolean(s.runs[id]));
  const { data } = useQuery({
    enabled: Boolean(ownerId && sessionId),
    // A run can start some: they're read again as it ends.
    queryKey: ["agent-related-sessions", ownerId, provider, sessionId, running],
    queryFn: () => agentApi.relatedSessions(provider, sessionId!),
    placeholderData: (previous, query) =>
      query?.queryKey.slice(0, 4).join() ===
      ["agent-related-sessions", ownerId, provider, sessionId].join()
        ? previous
        : undefined,
    refetchInterval: ({ state }) =>
      state.data && (running || state.data.some((s) => s.state === "working"))
        ? CHECK_WORKING_MS
        : false,
  });
  return data ?? [];
}

const STATES: Record<NonNullable<RelatedSession["state"]>, string> = {
  working: "Working",
  waiting: "Waiting",
  failed: "Failed",
  stopped: "Stopped",
};

/** What a related chat is to this one, and what it's doing. */
export const relatedLine = ({ relation, state }: RelatedSession) =>
  [relation === "parent" ? "Started this chat" : "Started from this chat", state && STATES[state]]
    .filter(Boolean)
    .join(" · ");
