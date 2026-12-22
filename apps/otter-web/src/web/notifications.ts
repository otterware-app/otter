import type { PageEffect } from "./protocol";

type Spec = Extract<PageEffect, { kind: "notify" }>;
type Match = Extract<PageEffect, { kind: "dismissNotification" }>;
type Shown = Pick<Spec, "id" | "chat" | "owner"> & { notification: Notification };

function optionsFor({ subtitle, body, icon, category, id, chat, silent }: Spec) {
  const options: NotificationOptions = { body: [subtitle, body].filter(Boolean).join(" · ") };
  const image = icon ?? (category === "agent" ? "/agent-icon.png" : undefined);
  if (image) options.icon = image;
  if (id || chat) options.tag = id ?? chat;
  if (silent !== undefined) options.silent = silent;
  return options;
}

const isAbout = (shown: Shown, { owner, id, chat }: Match) =>
  Boolean(
    (owner && owner === shown.owner) || (id && id === shown.id) || (chat && chat === shown.chat),
  );

export function pageNotifications(emit: (channel: string, params?: unknown) => void) {
  const showing = new Set<Shown>();
  let pendingOpenMessage: Spec["open"] | null = null;

  function openSubject({ chat, owner, event, open }: Spec) {
    if (chat) emit("agent:openChat", owner ? { id: chat, owner } : chat);
    if (event) emit("calendar:openEvent", event);
    if (open) {
      pendingOpenMessage = open;
      emit("mail:open");
    }
  }

  return {
    show(spec: Spec) {
      if (!("Notification" in window) || Notification.permission !== "granted") return;
      const notification = new Notification(spec.title, optionsFor(spec));
      const shown = { notification, id: spec.id, chat: spec.chat, owner: spec.owner };
      showing.add(shown);
      notification.addEventListener("close", () => showing.delete(shown));
      notification.addEventListener("click", () => {
        showing.delete(shown);
        window.focus();
        notification.close();
        openSubject(spec);
      });
    },
    dismiss(match: Match) {
      for (const shown of showing) {
        if (!isAbout(shown, match)) continue;
        showing.delete(shown);
        shown.notification.close();
      }
    },
    takePendingOpenMessage() {
      const target = pendingOpenMessage;
      pendingOpenMessage = null;
      return target;
    },
  };
}
