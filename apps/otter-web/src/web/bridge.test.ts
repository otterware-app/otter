// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { PageEffect } from "./protocol";

const page = vi.hoisted(() => ({ onEffect: (_effect: unknown) => {} }));
vi.mock("./backend", () => ({
  connectBackend: (options: typeof page) => {
    page.onEffect = options.onEffect;
    return { invoke: vi.fn(), resume: vi.fn() };
  },
}));
vi.mock("./connection-sign-in", () => ({}));
vi.mock("./translator", () => ({ hasBuiltInTranslator: false }));
vi.mock("./updates", () => ({ webUpdates: {} }));
vi.mock("./relay", () => ({ RELAY_URL: "https://relay.test" }));

class ShownNotification extends EventTarget {
  static permission = "granted";
  static all: ShownNotification[] = [];
  close = vi.fn(() => this.dispatchEvent(new Event("close")));
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    ShownNotification.all.push(this);
  }
  click() {
    this.dispatchEvent(new Event("click"));
  }
}

beforeEach(() => {
  vi.resetModules();
  ShownNotification.all = [];
  ShownNotification.permission = "granted";
  vi.stubGlobal("__DEMO__", false);
  vi.stubGlobal("Notification", ShownNotification);
  vi.stubGlobal("focus", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});
afterEach(() => vi.unstubAllGlobals());

async function openPage() {
  const { webBridge } = await import("./bridge");
  const events: [string, unknown][] = [];
  for (const channel of ["agent:openChat", "calendar:openEvent", "mail:open"]) {
    webBridge.on(channel, (params) => events.push([channel, params]));
  }
  const apply = (effect: Record<string, unknown>) => page.onEffect(effect as PageEffect);
  const notify = (spec: Record<string, unknown>) => {
    apply({ kind: "notify", title: "Title", ...spec });
    return ShownNotification.all.at(-1)!;
  };
  return { webBridge, events, apply, notify };
}

it("shows a notification with only what it has", async () => {
  const { notify } = await openPage();
  expect(notify({ body: "Body" }).options).toEqual({ body: "Body" });
  expect(
    notify({ subtitle: "Subtitle", body: "Body", id: "id", chat: "chat", silent: false }).options,
  ).toEqual({ body: "Subtitle · Body", tag: "id", silent: false });
  expect(notify({ chat: "chat", category: "agent" }).options).toEqual({
    body: "",
    tag: "chat",
    icon: "/agent-icon.png",
  });
  expect(notify({ category: "agent", icon: "/mine.png" }).options.icon).toBe("/mine.png");
});

it("shows none without permission", async () => {
  const { apply } = await openPage();
  ShownNotification.permission = "denied";
  apply({ kind: "notify", title: "Title" });
  expect(ShownNotification.all).toEqual([]);
});

it("opens what the notification is about", async () => {
  const { webBridge, events, notify } = await openPage();
  const event = { id: "event" };
  const open = { accountId: "account", messageId: "message" };
  const shown = notify({ chat: "chat" });
  shown.click();
  expect(shown.close).toHaveBeenCalledOnce();
  notify({ chat: "chat", owner: "owner" }).click();
  notify({ event, open }).click();
  notify({}).click();
  expect(events).toEqual([
    ["agent:openChat", "chat"],
    ["agent:openChat", { id: "chat", owner: "owner" }],
    ["calendar:openEvent", event],
    ["mail:open", undefined],
  ]);
  expect(window.focus).toHaveBeenCalledTimes(4);
  expect(await webBridge.invoke("window:takePendingOpenMessage")).toEqual(open);
  expect(await webBridge.invoke("window:takePendingOpenMessage")).toBeNull();
});

it("dismisses by owner, ID or chat, and never one already closed", async () => {
  const { apply, notify } = await openPage();
  const owned = notify({ owner: "owner" });
  const identified = notify({ id: "id" });
  const chat = notify({ chat: "chat" });
  const closed = notify({ chat: "chat" });
  const plain = notify({});
  closed.close();
  apply({ kind: "dismissNotification" });
  apply({ kind: "dismissNotification", id: "other", chat: "other", owner: "other" });
  expect(owned.close).not.toHaveBeenCalled();
  apply({ kind: "dismissNotification", owner: "owner" });
  expect(owned.close).toHaveBeenCalledOnce();
  expect(identified.close).not.toHaveBeenCalled();
  apply({ kind: "dismissNotification", id: "id", chat: "chat" });
  for (const each of [identified, chat, closed]) expect(each.close).toHaveBeenCalledOnce();
  expect(plain.close).not.toHaveBeenCalled();
});

it("counts unread mail in the tab's title", async () => {
  const { apply } = await openPage();
  apply({ kind: "badge", count: 3 });
  expect(document.title).toBe("(3) Otter");
  apply({ kind: "badge", count: 0 });
  expect(document.title).toBe("Otter");
});
