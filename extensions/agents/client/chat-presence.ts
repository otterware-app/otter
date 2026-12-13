import { host } from "@otter/client/host";
import { agentApi } from "./api.ts";
import { get, type ChatOwner } from "./chat-state.ts";

const WINDOW_ID = crypto.randomUUID();

let toldWatching: string | null = null;
let watchingOwner: ChatOwner | null = null;

/** Tells the account which agent session this window shows while it's in front, so its iPhones stay quiet about it. */
export function tellWatching(): void {
  const { owner, watched, conversations } = get();
  if (watchingOwner !== owner) {
    watchingOwner = owner;
    toldWatching = null;
  }
  if (!owner) return;
  const session =
    watched && host().focused()
      ? (conversations.find((c) => c.id === watched)?.sessionId ?? null)
      : null;
  if (session === toldWatching) return;
  toldWatching = session;
  void agentApi.watching({ window: WINDOW_ID, session }).catch(() => {});
}

export function stopWatching(): void {
  if (toldWatching === null) return;
  toldWatching = null;
  void agentApi.watching({ window: WINDOW_ID, session: null }).catch(() => {});
}
