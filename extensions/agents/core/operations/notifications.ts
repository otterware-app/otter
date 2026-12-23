import * as Effect from "effect/Effect";
import { realtime } from "@otter/runtime/identity/realtime";
import { makeNotifications } from "../notifications.ts";
import { providerOf, required, signal, text, type AgentHandlers } from "./input.ts";

const windowId = (value: unknown) => required(value, "A window is required.");
const sessionId = (value: unknown) => required(value, "A session id is required.");

export const notificationOperations = Effect.gen(function* () {
  const notifications = yield* makeNotifications;
  return {
    notifyAsk: (p) =>
      signal(() => {
        const key = text(p?.key);
        const title = text(p?.title);
        const kind = text(p?.kind);
        if (
          !key ||
          !title ||
          (kind !== "approval" && kind !== "question" && kind !== "message" && kind !== "finished")
        )
          throw new Error("A key, kind, and title are required.");
        notifications.notifyAsk(providerOf(p), {
          key,
          kind,
          title,
          body: text(p.body) || undefined,
          chat: text(p.chat) || undefined,
          session: text(p.session) || undefined,
          chatTitle: text(p.chatTitle) || undefined,
          taskName: text(p.taskName) || undefined,
          options: Array.isArray(p.options)
            ? p.options.filter((option) => typeof option === "string" && option !== "")
            : undefined,
          persona: text(p.persona) || undefined,
          mark: text(p.mark) || undefined,
          viewing: p.viewing === true,
          appFocused: p.appFocused === true,
        });
      }),
    dismissNotification: (p) =>
      signal(() =>
        notifications.dismissNotification({
          id: text(p?.id) || undefined,
          chat: text(p?.chat) || undefined,
        }),
      ),
    watching: (p) =>
      signal(() => {
        const window = windowId(p?.window);
        const session = p.session === null ? null : sessionId(p.session);
        realtime.current().setWatching(window, session);
      }),
    presence: (p) =>
      signal(() => {
        const window = windowId(p?.window);
        if (typeof p.active !== "boolean") throw new Error("Invalid window presence.");
        realtime.current().setWindowPresence(window, p.active);
      }),
    noteSent: (p) =>
      signal(() => {
        const session = sessionId(p?.session);
        realtime.current().noteAgentSent(session);
      }),
    noteResolved: (p) =>
      signal(() => {
        const session = sessionId(p?.session);
        realtime.current().noteAgentResolved(session, text(p?.id) || undefined);
      }),
  } satisfies AgentHandlers;
});
