import { isProviderUsable } from "./agent-providers.ts";
import { agentApi, type AgentId, type ProviderSnapshot } from "./api.ts";
import { get, patchConversation, set, isElsewhere, captureChatOwner } from "./chat-state.ts";
import { endRun } from "./chat-turns.ts";
import { loadChat } from "./chat-cache.ts";

const resumeTried = new Map<string, ProviderSnapshot>();
const watchedSessions = new Map<AgentId, string>();

export function resetSessions() {
  resumeTried.clear();
  watchedSessions.clear();
}

/**
 * A turn the app quit during (or lost the connection in) is picked up
 * again: the provider shows how far its run got, then streams the rest.
 * Tried once per provider state, so a gateway that comes back retries it.
 */
export function resumeRuns(providers: ProviderSnapshot[]): void {
  const current = captureChatOwner();
  for (const c of get().conversations) {
    const requestId = c.openRequest;
    const host = providers.find((p) => p.id === c.provider);
    if (!requestId || !c.sessionId || get().runs[c.id] || !host || !isProviderUsable(host))
      continue;
    if (resumeTried.get(requestId) === host) continue;
    resumeTried.set(requestId, host);
    const sessionId = c.sessionId;
    const giveUp = () => {
      patchConversation(c.id, (current) =>
        current.openRequest === requestId ? { ...current, openRequest: null } : current,
      );
      endRun(requestId);
    };
    void (async () => {
      // The run's turns stream after the chat's own, so those come first.
      if (!c.loaded) await loadChat(c.id);
      const chat = get().conversations.find((chat) => chat.id === c.id);
      if (!current() || get().runs[c.id] || chat?.openRequest !== requestId) return;
      set((s) => ({
        runs: { ...s.runs, [c.id]: { requestId, convoId: c.id, provider: c.provider } },
      }));
      try {
        const { resumed } = await agentApi.resume({
          provider: c.provider,
          requestId,
          sessionId,
          resumeFrom: chat.turns.find((turn) => turn.id === `u-${requestId}`)?.resumeFrom,
          chatId: c.id,
        });
        if (current() && !resumed) giveUp();
      } catch {
        if (current()) endRun(requestId);
      }
    })().catch(() => {
      if (current()) resumeTried.delete(requestId);
    });
  }
}

/** This device's chats with a session, so the provider can show runs the agent starts itself. */
export function watchSessions(providers: ProviderSnapshot[]): void {
  const current = captureChatOwner();
  const { conversations, device, background } = get();
  const usable = new Set(providers.filter(isProviderUsable).map((host) => host.id));
  // One turned off or removed stopped saying what it runs.
  if (Object.keys(background).some((id) => !usable.has(id)))
    set({
      background: Object.fromEntries(Object.entries(background).filter(([id]) => usable.has(id))),
    });
  for (const host of providers) {
    if (!isProviderUsable(host)) {
      // Turned off, it stopped watching: watched again once it's back.
      watchedSessions.delete(host.id);
      continue;
    }
    const sessions = conversations
      .filter((c) => c.provider === host.id && c.sessionId && !isElsewhere(c, device))
      .map((c) => ({
        id: c.sessionId!,
        // A turn in flight is picked up again with all it led to: nothing to catch up on.
        since: c.openRequest
          ? Number.MAX_SAFE_INTEGER
          : (c.turns.findLast((t) => t.finishedAt)?.finishedAt ?? c.updatedAt),
        ...(c.cursor && { cursor: c.cursor }),
      }));
    // Watched again once it's connected: an agent's sessions with no chat yet are found then too.
    const key = JSON.stringify([host.installed, host.status, sessions]);
    if (watchedSessions.get(host.id) === key) continue;
    watchedSessions.set(host.id, key);
    void agentApi.watch(host.id, sessions).catch(() => {
      if (current() && watchedSessions.get(host.id) === key) watchedSessions.delete(host.id);
    });
  }
}
