import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import type * as Fiber from "effect/Fiber";
import { getOtterUser, onOtterAccountChange } from "@otter/runtime/identity/otter-account";
import { attempt } from "@otter/runtime/effects";
import { subscribe, supervised } from "@otter/runtime/background";
import { accountDataId } from "@otter/runtime/account-copy";
import { broadcast } from "@otter/runtime/events";
import { platform, type NotificationSpec } from "@otter/runtime/platform";
import { fetchImageAsDataUrl } from "@otter/runtime/images";
import { getSettings } from "@otter/runtime/preferences/settings-store";
import { getProviderSettings } from "./settings.ts";
import {
  type AgentEntry,
  type AgentId,
  type AgentNoticeKind,
} from "@otter/contracts/agent-provider";
import { agentPersona } from "./providers.ts";

type Entry = {
  viewing: boolean;
  appFocused: boolean;
  chat?: string;
  fiber?: Fiber.Fiber<void, Error>;
};

/** How long every window (each web tab, the desktop window) gets to report an ask. */
const ASK_SETTLE_MS = 500;

const conversationOf = (ask: { chatTitle?: string; taskName?: string }) =>
  ask.chatTitle?.trim() || ask.taskName?.trim();

function formatAgentNotice(
  kind: AgentNoticeKind,
  agentName: string,
  ask: { title: string; body?: string; chatTitle?: string; taskName?: string },
): { title: string; body?: string } {
  const where = conversationOf(ask);
  const title = where ? `${agentName} · ${where}` : agentName;
  const what = ask.body?.trim() || ask.title;
  switch (kind) {
    case "approval":
      return { title, body: `Needs approval: ${what}` };
    case "question":
      return { title, body: `Asks: ${what}` };
    case "message":
      return { title, body: ask.body?.trim() || "Sent you a message" };
    case "finished":
      return { title, body: ask.body?.trim() ? `Finished: ${ask.body.trim()}` : "Finished" };
  }
}

/** What the notification lets you do without opening the chat (macOS). */
function noticeActions(
  kind: AgentNoticeKind,
  agentName: string,
  options: string[] | undefined,
): { actions?: string[]; reply?: string } {
  switch (kind) {
    case "approval":
      return { actions: ["Approve", "Deny"] };
    case "question":
      return options ? { actions: options, reply: `Answer ${agentName}` } : {};
    case "message":
    case "finished":
      return { reply: `Reply to ${agentName}` };
  }
}

type Ask = {
  key: string;
  kind: AgentNoticeKind;
  title: string;
  body?: string;
  chat?: string;
  /** The chat's session. */
  session?: string;
  chatTitle?: string;
  taskName?: string;
  /** A question's choices, when one tap answers it. */
  options?: string[];
  /** Which of the agent's own agents the chat is with (an OpenClaw gateway's Rowan). */
  persona?: string;
  /** Its kind's mark (SVG), for an agent without a picture. */
  mark?: string;
  viewing: boolean;
  appFocused: boolean;
};

type Sender = ReturnType<typeof senderOf>;

function senderOf(id: AgentId, ask: Ask, agents: AgentEntry[]) {
  const agent = agents.find((a) => a.id === id);
  const persona = ask.persona ? agentPersona(id, ask.persona) : undefined;
  return {
    id: persona ? `${id}:${persona.slug}` : id,
    name: persona?.name ?? agent?.name ?? "Your agent",
    avatar: persona?.avatar,
    emoji: persona?.emoji,
    fallbackAvatar: agent?.avatar,
  };
}

const ownPicture = Effect.fn("Agents.noticePicture")(function* ({ avatar }: Sender) {
  if (!avatar?.startsWith("https:")) return avatar;
  const fetched = yield* attempt(() => fetchImageAsDataUrl(avatar)).pipe(
    Effect.catch(() => Effect.succeed(undefined)),
  );
  return fetched ?? undefined;
});

function osNotice(
  provider: AgentId,
  ask: Ask,
  { id, name, emoji }: Sender,
  icon: string | null | undefined,
): NotificationSpec {
  const conversation = conversationOf(ask);
  return {
    id: ask.key,
    owner: accountDataId(),
    category: "agent",
    ...formatAgentNotice(ask.kind, name, ask),
    ...noticeActions(ask.kind, name, ask.options),
    ...(icon && { icon }),
    agent: {
      id,
      name,
      ...(emoji && { emoji }),
      ...(ask.mark && { mark: ask.mark }),
      ...(conversation && { conversation }),
    },
    ...(ask.kind === "finished" && { silent: true }),
    chat: ask.chat,
    ...(ask.session && { session: { agentId: provider, sessionKey: ask.session } }),
  };
}

const deliver = Effect.fn("Agents.deliverNotice")(function* (id: AgentId, ask: Ask, entry: Entry) {
  yield* Effect.sleep(ASK_SETTLE_MS);
  if (entry.viewing) return;
  const settings = yield* attempt(getSettings);
  const { agents } = getProviderSettings();
  if (entry.viewing) return;
  const mode = settings.agentNotificationsMode ?? "all";
  if (mode === "off" || (mode === "needs-you" && ask.kind === "finished")) return;
  const sender = senderOf(id, ask, agents);
  if (entry.appFocused) {
    broadcast("agent:inAppNotice", {
      id: ask.key,
      kind: ask.kind,
      ...formatAgentNotice(ask.kind, sender.name, ask),
      chat: ask.chat,
      agentName: sender.name,
    });
    return;
  }
  const picture = yield* ownPicture(sender);
  if (entry.viewing) return;
  const icon = picture ?? (sender.emoji ? undefined : sender.fallbackAvatar);
  platform().notify(osNotice(id, ask, sender, icon));
});

export const makeNotifications = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime<never, void, Error>();
  const asks = new Map<string, Entry>();
  let account = getOtterUser()?.id;
  let owner = accountDataId();
  yield* subscribe(() =>
    onOtterAccountChange(() => {
      const next = getOtterUser()?.id;
      if (account === next && owner === accountDataId()) return;
      if (owner) platform().dismissNotification?.({ owner });
      owner = accountDataId();
      account = next;
      for (const entry of asks.values()) entry.fiber?.interruptUnsafe();
      asks.clear();
    }),
  );

  function notifyAsk(id: AgentId, ask: Ask) {
    const seen = asks.get(ask.key);
    if (seen) {
      seen.viewing ||= ask.viewing;
      seen.appFocused ||= ask.appFocused;
      return;
    }
    const entry: Entry = { viewing: ask.viewing, appFocused: ask.appFocused, chat: ask.chat };
    asks.set(ask.key, entry);
    const fiber = run(supervised("Agents.notification", deliver(id, ask, entry)));
    entry.fiber = fiber;
    fiber.addObserver(() => {
      entry.fiber = undefined;
      if (asks.size > 512) {
        for (const [key, old] of asks)
          if (!old.fiber) {
            asks.delete(key);
            if (asks.size <= 512) break;
          }
      }
    });
  }

  function dismissNotification(match: { id?: string; chat?: string }) {
    if (!match.id && !match.chat) return;
    for (const [key, entry] of asks) {
      if (key === match.id || (match.chat && entry.chat === match.chat))
        entry.fiber?.interruptUnsafe();
    }
    platform().dismissNotification?.(match);
  }
  return { notifyAsk, dismissNotification };
});
