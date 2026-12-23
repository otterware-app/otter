import type { RelaySocket } from "../platform.ts";
import { deviceInfo } from "../services.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import { captureContext } from "../scope.ts";
import {
  WATCHING_FOR_MS,
  type PresenceDevice,
  type ResolvedMessage,
  type SentMessage,
  type WatchingMessage,
} from "@otter/contracts/relay";
import { type Platform } from "../platform.ts";

export function createPresence(connected: () => RelaySocket | null) {
  const clock = Context.get(captureContext(), Clock.Clock);
  const watching = new Map<string, string>();
  /** Active web tabs and when they last reported user activity. */
  const activeWindows = new Map<string, number>();
  /** Desktop system-level activity (unlocked and not idle), from Electron powerMonitor. */
  let systemActive = false;
  /** Whether the last presence frame sent on the current socket reported active: true. */
  let lastReportedActive = false;

  const DEVICES: Record<Platform["kind"], PresenceDevice> = {
    desktop: "desktop",
    web: "web",
    mobile: "ios",
  };
  const deviceKind = (): PresenceDevice => DEVICES[deviceInfo().kind];

  const isActive = (): boolean => {
    if (systemActive) return true;
    const now = clock.currentTimeMillisUnsafe();
    for (const [win, at] of activeWindows) {
      if (now - at >= WATCHING_FOR_MS) activeWindows.delete(win);
    }
    return activeWindows.size > 0;
  };

  function sayWatching(): void {
    const socket = connected();
    if (!socket) return;
    const [session = null] = watching.values();
    const active = isActive();
    lastReportedActive = active;
    socket.send(
      JSON.stringify({
        type: "watching",
        session,
        active,
        device: deviceKind(),
      } satisfies WatchingMessage),
    );
  }

  /**
   * A window shows an agent's chat and has focus, or no longer does: the relay doesn't push to the
   * account's iPhones about a chat someone is looking at.
   */
  function setWatching(window: string, session: string | null): void {
    const [before = null] = watching.values();
    if (session) watching.set(window, session);
    else watching.delete(window);
    const [now = null] = watching.values();
    if (now !== before) sayWatching();
  }

  /** A web tab reports whether the user is active in it right now. */
  function setWindowPresence(window: string, active: boolean): void {
    const before = isActive();
    if (active) activeWindows.set(window, clock.currentTimeMillisUnsafe());
    else activeWindows.delete(window);
    if (isActive() !== before) sayWatching();
  }

  function setSystemPresence(active: boolean): void {
    const before = isActive();
    systemActive = active;
    if (isActive() !== before) sayWatching();
  }

  /** Tells the relay this device sent a message in `session`, so replies follow back to it. */
  function noteAgentSent(session: string): void {
    const socket = connected();
    if (!session || !socket) return;
    socket.send(
      JSON.stringify({
        type: "sent",
        session,
        device: deviceKind(),
        at: clock.currentTimeMillisUnsafe(),
      } satisfies SentMessage),
    );
  }

  /** Tells the relay an approval or question in `session` was answered here, cancelling queued phone escalation. */
  function noteAgentResolved(session: string, id?: string): void {
    const socket = connected();
    if (!session || !socket) return;
    socket.send(
      JSON.stringify({
        type: "resolved",
        session,
        ...(id ? { id } : {}),
      } satisfies ResolvedMessage),
    );
  }

  function forgetPresence() {
    watching.clear();
    activeWindows.clear();
    systemActive = false;
    lastReportedActive = false;
  }

  function heartbeat() {
    if (watching.size > 0 || isActive() || lastReportedActive) sayWatching();
  }
  return {
    setWatching,
    setWindowPresence,
    setSystemPresence,
    noteAgentResolved,
    noteAgentSent,
    sayWatching,
    forgetPresence,
    heartbeat,
  };
}
