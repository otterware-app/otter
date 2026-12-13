import { clipboard, Notification } from "electron";
import type { NotificationAction } from "@otter/contracts/events";
import type { NotificationSpec, NotificationMatch } from "@otter/core";

import { logger } from "../logger.ts";
import { openMeeting } from "../menu-bar.ts";
import { hostOS } from "../os/index.ts";
import { focusMainWindow, getMainWindow } from "../windows/main-window.ts";
import { setPendingOpenMessage, type OpenMessageTarget } from "./open-message-target.ts";

const chatTarget = (id: string, owner?: string) => (owner ? { id, owner } : id);

const MAX_AWAITING_CLICK = 50;
type ShownNotification = NotificationMatch & { notification: Notification };
const notificationsAwaitingClick = new Set<ShownNotification>();

/** The main window's page answers it, as the chat's own controls would; it runs while hidden. */
function sendToWindow(done: NotificationAction) {
  getMainWindow()?.webContents.send("notification:action", done);
}

/** Agents get a sound of their own, so you can tell them from mail and the calendar without looking. */
const AGENT_SOUND = "Glass";

const postedAsAgent = new Map<string, NotificationMatch & { chat: string; actions: string[] }>();
let answeringAgentNotifications = false;

/** An agent's notification from the agent itself (its picture, Messages' layout), where the build can. */
function postAsAgent(
  effect: NotificationSpec & { agent: NonNullable<NotificationSpec["agent"]> },
  chat: string,
): boolean {
  const notifier = hostOS.agentNotifications?.();
  if (!notifier) return false;
  if (!answeringAgentNotifications) {
    answeringAgentNotifications = true;
    notifier.onResponse(({ id, chat, action, reply }) => {
      const posted = postedAsAgent.get(id);
      if (!posted || posted.chat !== chat) return;
      postedAsAgent.delete(id);
      const target = { id: posted.id, owner: posted.owner, chat };
      if (reply !== undefined) return sendToWindow({ ...target, reply });
      if (action !== undefined) return sendToWindow({ ...target, action: posted.actions[action] });
      void focusMainWindow().then((win) =>
        win.webContents.send("agent:openChat", chatTarget(chat, posted.owner)),
      );
    });
  }
  // The same provider may reuse a logical ask id in another login. A response
  // from Notification Center must refer to the specific notification we posted.
  const id = crypto.randomUUID();
  const actions = effect.actions ?? [];
  postedAsAgent.set(id, { id: effect.id, owner: effect.owner, chat, actions });
  if (postedAsAgent.size > MAX_AWAITING_CLICK) {
    const oldest = postedAsAgent.keys().next().value!;
    postedAsAgent.delete(oldest);
    notifier.remove([oldest]);
  }
  // The addon decodes it: a picture may be WebP or SVG, which nativeImage can't read.
  const picture = effect.icon?.startsWith("data:image/")
    ? fetch(effect.icon)
        .then((response) => response.arrayBuffer())
        .then((bytes) => Buffer.from(bytes))
        .catch(() => undefined)
    : Promise.resolve(undefined);
  void picture
    .then((image) => {
      if (!postedAsAgent.has(id)) return;
      return notifier.post({
        id,
        chat,
        ...(effect.agent.conversation ? { conversation: effect.agent.conversation } : {}),
        ...(effect.body ? { body: effect.body } : {}),
        ...(effect.silent ? { silent: true } : { sound: AGENT_SOUND }),
        ...(actions.length > 0 ? { actions } : {}),
        ...(effect.reply ? { reply: effect.reply } : {}),
        sender: {
          id: effect.agent.id,
          name: effect.agent.name,
          ...(image ? { image } : {}),
          ...(effect.agent.emoji ? { emoji: effect.agent.emoji } : {}),
          ...(effect.agent.mark ? { mark: effect.agent.mark } : {}),
        },
      });
    })
    // Dismissed (the chat opened, the ask resolved) while macOS was still taking it.
    .then(() => postedAsAgent.has(id) || notifier.remove([id]))
    .catch((error: unknown) => {
      postedAsAgent.delete(id);
      logger.error("notify", "posting as the agent failed", error);
    });
  return true;
}

export function showNotification(
  effect: NotificationSpec,
  trashMessage: (target: OpenMessageTarget) => Promise<unknown>,
): void {
  const {
    owner,
    id,
    category,
    silent,
    open,
    chat,
    event,
    join,
    code,
    actions,
    reply,
    title,
    subtitle,
    body,
  } = effect;
  if (effect.agent && chat && postAsAgent({ ...effect, agent: effect.agent }, chat)) return;
  if (!Notification.isSupported()) return;
  const buttons = code ? ["Copy & trash"] : join ? ["Join"] : (actions ?? []);
  const options = { title, subtitle, body };
  if (!hostOS.notificationSubtitles && options.subtitle) {
    options.body = options.body ? `${options.subtitle}\n${options.body}` : options.subtitle;
    delete options.subtitle;
  }
  const notification = new Notification({
    ...options,
    groupId: category,
    ...(category === "agent" && !silent ? { sound: AGENT_SOUND } : {}),
    ...(silent !== undefined ? { silent } : {}),
    ...(buttons.length > 0 && {
      actions: buttons.map((text) => ({ type: "button" as const, text })),
    }),
    ...(reply && { hasReply: true, replyPlaceholder: reply }),
  });
  const shown: ShownNotification = { notification, id, chat, owner };
  notificationsAwaitingClick.add(shown);
  if (notificationsAwaitingClick.size > MAX_AWAITING_CLICK) {
    const oldest = notificationsAwaitingClick.values().next().value!;
    notificationsAwaitingClick.delete(oldest);
    oldest.notification.close();
  }
  notification.on("close", () => {
    notificationsAwaitingClick.delete(shown);
  });
  notification.on("click", () => {
    if (!notificationsAwaitingClick.delete(shown)) return;
    if (open) setPendingOpenMessage(open);
    void focusMainWindow().then((win) => {
      if (open) win.webContents.send("mail:open");
      if (chat) win.webContents.send("agent:openChat", chatTarget(chat, owner));
      if (event) win.webContents.send("calendar:openEvent", event);
    });
  });
  notification.on("action", ({ actionIndex }) => {
    if (!notificationsAwaitingClick.delete(shown)) return;
    if (join) return void openMeeting(join);
    if (!code) return sendToWindow({ id, chat, owner, action: buttons[actionIndex] });
    clipboard.writeText(code);
    if (open) {
      trashMessage(open).catch((err: unknown) =>
        logger.warn("notify", "trashing the code's mail failed", String(err)),
      );
    }
  });
  notification.on("reply", ({ reply }) => {
    if (!notificationsAwaitingClick.delete(shown)) return;
    sendToWindow({ id, chat, owner, reply });
  });
  notification.show();
}

export function dismissNotification(match: NotificationMatch): void {
  const matches = (target: NotificationMatch) =>
    (match.id && target.id === match.id) ||
    (match.chat && target.chat === match.chat) ||
    (match.owner && target.owner === match.owner);
  for (const [id, posted] of postedAsAgent) {
    if (matches(posted)) {
      postedAsAgent.delete(id);
      hostOS.agentNotifications?.()?.remove([id]);
    }
  }
  for (const shown of notificationsAwaitingClick) {
    if (matches(shown)) {
      notificationsAwaitingClick.delete(shown);
      shown.notification.close();
    }
  }
}
