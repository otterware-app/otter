/**
 * Adapted from T3 Code (github.com/pingdotgg/t3code, `presentPendingBackgroundWork` in
 * packages/client-runtime/src/state/threadExecution.ts; MIT, see THIRD_PARTY_NOTICES.md).
 */
import type { BackgroundWork } from "./api.ts";
import type { ChatsState, Conversation } from "./chat-state.ts";

export type BackgroundPresentation = {
  /** "Running · Watch the release", "Waiting on 2 commands". */
  title: string;
  /** What the title counts, by the names there are: "Watch the release, Build the docs". */
  description: string;
  waiting: boolean;
  /** When the only one started. */
  startedAt?: number;
  items: { id: string; label: string; startedAt?: number }[];
};

type Session = Pick<Conversation, "id" | "provider" | "sessionId">;

export const sessionWork = (s: Pick<ChatsState, "background">, chat: Session) =>
  (chat.sessionId && s.background[chat.provider]?.find((w) => w.sessionId === chat.sessionId)) ||
  null;

/** What a chat's agent left running; null while a run goes, which says what the chat does. */
export const chatBackground = (s: Pick<ChatsState, "runs" | "background">, chat: Session) =>
  s.runs[chat.id] ? null : sessionWork(s, chat);

/** The chats whose agent left something running, which don't settle for being quiet. */
export const chatsInBackground = (s: Pick<ChatsState, "runs" | "background" | "conversations">) =>
  s.conversations.flatMap((chat) => (chatBackground(s, chat) ? [chat.id] : []));

export function presentBackgroundWork({
  waiting,
  commands,
}: BackgroundWork): BackgroundPresentation {
  const items = commands.map(({ title, ...command }) => ({
    ...command,
    label: title ?? "Command",
  }));
  const verb = waiting ? "Waiting" : "Running";
  const on = waiting ? "Waiting on" : "Running";
  const [only] = commands;
  if (commands.length === 1)
    return {
      title: only.title ? `${verb} · ${only.title}` : `${on} a command`,
      description: "",
      waiting,
      startedAt: only.startedAt,
      items,
    };
  return {
    title: `${on} ${commands.length} commands`,
    description: commands.flatMap(({ title }) => title ?? []).join(", "),
    waiting,
    items,
  };
}
