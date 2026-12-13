import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { UsageTransport } from "./usage.ts";

const storage = new Map<string, string>();
const listeners = new Map<string, (params: unknown) => void>();
const invoke = vi.fn();
const send = vi.fn();
const stop = vi.fn();
let resolveStartup: (settings: { usageAnalytics: boolean }) => void;
let startup: Promise<void>;

type Usage = typeof import("./usage.ts");

const app: UsageTransport["app"] = {
  app: "otter",
  platform: "mac",
  version: "1.2.3",
  channel: "stable",
};

async function load(choice: boolean | null | "pending" = true): Promise<Usage> {
  vi.resetModules();
  const { setHost } = await import("./host.ts");
  setHost({
    storage: {
      get: (key) => storage.get(key) ?? null,
      set: (key, value) => void storage.set(key, value),
    },
    focused: () => true,
    onFocusChange: () => () => {},
    onLeave: () => () => {},
    notice: () => () => {},
    agentMark: () => undefined,
    usage: { app, send, stop },
  });
  invoke.mockImplementation((channel: string, patch?: { usageAnalytics?: boolean }) =>
    channel === "settings:get"
      ? choice === "pending"
        ? new Promise((resolve) => {
            resolveStartup = resolve;
          })
        : Promise.resolve({ usageAnalytics: choice })
      : Promise.resolve(patch ?? {}),
  );
  const usage = await import("./usage.ts");
  startup = usage.startUsage();
  if (choice !== "pending") await startup;
  return usage;
}

const sentEvents = () => send.mock.calls.map(([, event]) => event as string);

beforeEach(() => {
  storage.clear();
  listeners.clear();
  invoke.mockReset();
  send.mockReset();
  stop.mockReset();
  (globalThis as { desktopBridge?: unknown }).desktopBridge = {
    invoke,
    on: (channel: string, listener: (params: unknown) => void) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    },
  };
});

afterEach(() => vi.useRealTimers());

it("keeps only the event's own properties, with plain values", async () => {
  const { track } = await load();
  track("command_run", {
    command: "compose",
    // Not the event's, or not a plain word: an address, a URL, text.
    ...({ email: "you@example.com", subject: "Hello" } as object),
  } as { command: string });
  track("command_run", { command: "mailbox:you@example.com" });
  track("app_opened", {
    gmail: "2-3",
    agent_kinds: ["codex", "claude", "a name with spaces", "https://x.dev/y"],
    mail_layout: "split",
  });

  expect(send.mock.calls).toEqual([
    [expect.any(String), "command_run", { ...app, command: "compose" }],
    [expect.any(String), "command_run", { ...app }],
    [
      expect.any(String),
      "app_opened",
      { ...app, gmail: "2-3", agent_kinds: ["claude", "codex"], mail_layout: "split" },
    ],
  ]);
});

it("counts only the settings that are switches or choices", async () => {
  const { trackSetting } = await load();
  trackSetting("otter:mail-layout", "split");
  trackSetting("otter:full-width-rows", "true");
  trackSetting("calendarReminders", false);
  trackSetting("otter:themes:v1", "{}");
  trackSetting("readLanguages", ["en"]);
  trackSetting("otter:interface-font-size", "16");
  trackSetting("syncIntervalSeconds", 300);
  trackSetting("calendar:default-calendar", "someone@example.com");

  expect(send.mock.calls.map(([, , p]) => [p.setting, p.value])).toEqual([
    ["otter:mail-layout", "split"],
    ["otter:full-width-rows", true],
    ["calendarReminders", false],
    ["otter:interface-font-size", "16"],
    ["syncIntervalSeconds", "300"],
  ]);
});

it("sends nothing and keeps no id until the user says yes", async () => {
  const { track } = await load(null);
  track("search");
  track("app_opened");
  expect(send).not.toHaveBeenCalled();
  expect(storage.get("otter:usage")).toBeUndefined();
});

it("sends nothing after the user says no, and forgets the install", async () => {
  const { track, chooseUsage } = await load(true);
  track("search");
  expect(storage.get("otter:usage")).toContain('"id"');

  await chooseUsage(false, "settings");
  track("search");

  expect(sentEvents()).toEqual(["search"]);
  expect(stop).toHaveBeenCalledOnce();
  expect(storage.get("otter:usage")).toBe("");
  expect(invoke).toHaveBeenCalledWith("settings:set", { usageAnalytics: false });
});

it("holds what happens before the choice is known, and drops it on no", async () => {
  const { track } = await load("pending");
  track("search");
  listeners.get("settings:changed")?.({ usageAnalytics: false });
  expect(send).not.toHaveBeenCalled();
});

it("sends what it held once the choice is a yes", async () => {
  const { track } = await load("pending");
  track("search");
  expect(send).not.toHaveBeenCalled();
  listeners.get("settings:changed")?.({ usageAnalytics: true });
  expect(sentEvents()).toEqual(["search"]);
});

it("sends the heartbeat at most once a day", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 2, 9));
  const first = await load();
  first.track("app_opened");
  first.track("app_opened");
  vi.setSystemTime(new Date(2026, 11, 2, 23));
  // A relaunch the same day.
  const second = await load();
  second.track("app_opened");
  vi.setSystemTime(new Date(2026, 11, 3, 8));
  second.track("app_opened");

  expect(sentEvents()).toEqual(["app_opened", "app_opened"]);
});

it("sends each setup step once per install, and per provider", async () => {
  const { track } = await load();
  track("mailbox_added", { provider: "gmail" });
  track("mailbox_added", { provider: "gmail" });
  track("mailbox_added", { provider: "imap" });
  track("first_sync_done");
  track("first_sync_done");

  expect(sentEvents()).toEqual(["mailbox_added", "mailbox_added", "first_sync_done"]);
});

it("keeps one install id across events and launches", async () => {
  const first = await load();
  first.track("search");
  const second = await load();
  second.track("search");
  const [a, b] = send.mock.calls.map(([id]) => id as string);
  expect(a).toMatch(/^[\da-f-]{36}$/);
  expect(b).toBe(a);
});

it("keeps the install id when the choice reads as unasked for a moment", async () => {
  const { track } = await load(true);
  track("search");
  listeners.get("settings:changed")!({ usageAnalytics: null });
  track("search");
  listeners.get("settings:changed")!({ usageAnalytics: true });
  track("search");
  const [a, b] = send.mock.calls.map(([id]) => id as string);
  expect(sentEvents()).toEqual(["search", "search"]);
  expect(b).toBe(a);
});

it("rebuilds an SDK's event from what's allowed, and drops its own", async () => {
  const { anonymousEvent } = await load();
  expect(anonymousEvent({ event: "$pageview", properties: {} }, "install")).toBeNull();
  expect(anonymousEvent({ event: "$exception", properties: {} }, "install")).toBeNull();
  expect(anonymousEvent({ event: "search", properties: {} }, "")).toBeNull();
  const event = anonymousEvent(
    {
      event: "search",
      properties: {
        token: "phc_x",
        distinct_id: "sdk-made",
        $current_url: "https://otter.otterware.app/mail/you@gmail.com/INBOX/1",
        $device_name: "Someone's iPhone",
        $lib: "web",
        app: "otter",
        command: "compose",
      },
      $set: { email: "you@example.com" },
    },
    "install",
  );
  expect(event).toEqual({
    event: "search",
    properties: {
      token: "phc_x",
      distinct_id: "install",
      $process_person_profile: false,
      $geoip_disable: true,
      $lib: "web",
      app: "otter",
      command: "compose",
    },
  });
});

it("never fails the action it counts", async () => {
  const { track } = await load();
  const full = vi.spyOn(storage, "set").mockImplementation(() => {
    throw new DOMException("Storage is full", "QuotaExceededError");
  });
  expect(() => track("message_sent")).not.toThrow();
  full.mockRestore();
});

it("says where a yes came from, once", async () => {
  const { chooseUsage } = await load(null);
  await chooseUsage(true, "prompt");
  await chooseUsage(true, "settings");
  expect(send.mock.calls.map(([, event, p]) => [event, p.from])).toEqual([
    ["usage_enabled", "prompt"],
  ]);
});

it("tallies the day in ranges and sends it when the next day begins", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 2, 9));
  const { count, countSpace } = await load();
  for (let i = 0; i < 6; i++) count("archived");
  count("conversations_opened");
  countSpace("mail");
  countSpace("mail");
  countSpace("a space with words");
  expect(send).not.toHaveBeenCalled();

  vi.setSystemTime(new Date(2026, 11, 3, 8));
  count("trashed");

  expect(send.mock.calls).toEqual([
    [
      expect.any(String),
      "day_summary",
      {
        ...app,
        active_minutes: "0-4",
        spaces: ["mail"],
        conversations_opened: "1-4",
        archived: "5-19",
        trashed: "0",
        starred: "0",
        labelled: "0",
        agent_chats_opened: "0",
      },
    ],
  ]);
  expect(JSON.parse(storage.get("otter:usage-day") ?? "")).toMatchObject({
    counts: { trashed: 1 },
  });
});

it("tallies nothing before a yes, and forgets the day on a no", async () => {
  const { count, chooseUsage } = await load(null);
  count("archived");
  expect(storage.get("otter:usage-day")).toBeUndefined();
  await chooseUsage(true, "setup");
  count("archived");
  expect(storage.get("otter:usage-day")).toContain("archived");
  await chooseUsage(false, "settings");
  expect(storage.get("otter:usage-day")).toBe("");
});

it("sends the settings' values with the day's heartbeat, and counts minutes in front", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval"] });
  vi.setSystemTime(new Date(2026, 11, 2, 9));
  const { startHeartbeat } = await load();
  invoke.mockImplementation(() =>
    Promise.resolve({ usageAnalytics: true, notificationsMode: "inbox", syncIntervalSeconds: 60 }),
  );
  storage.set("otter:mail-layout", "split");
  storage.set("otter:full-width-rows", "true");
  startHeartbeat(async () => ({ gmail: "1" }));
  await vi.waitFor(() => expect(sentEvents()).toEqual(["app_opened", "settings_snapshot"]));

  const snapshot = send.mock.calls[1][2] as Record<string, unknown>;
  expect(snapshot).toMatchObject({
    notificationsMode: "inbox",
    syncIntervalSeconds: "60",
    "otter:mail-layout": "split",
    "otter:full-width-rows": true,
    "calendar:week-start": "default",
  });
  expect(Object.keys(snapshot)).not.toContain("usageAnalytics");

  vi.advanceTimersByTime(3 * 60_000);
  expect(JSON.parse(storage.get("otter:usage-day") ?? "")).toMatchObject({ minutes: 3 });
});

it("gives ranges between edges", async () => {
  const { range } = await load();
  expect([0, 1, 4, 5, 99, 100, 5000].map((n) => range(n, [1, 5, 100]))).toEqual([
    "0",
    "1-4",
    "1-4",
    "5-99",
    "5-99",
    "100+",
    "100+",
  ]);
});

it("says why adding a mailbox didn't finish, never the error's text", async () => {
  await load();
  const { mailApi } = await import("./mail/api.ts");
  invoke.mockImplementation((channel: string, params?: { email?: string }) =>
    channel === "gmail:addAccount" && !params?.email
      ? Promise.resolve(null)
      : channel === "gmail:addImapAccount"
        ? Promise.reject(new Error("you@example.com: AUTHENTICATIONFAILED Invalid credentials"))
        : channel === "gmail:addOutlookAccount"
          ? Promise.reject(new Error("Something odd at imap.example.com"))
          : Promise.reject(new Error("Google sign-in failed: access_denied")),
  );
  await mailApi.addAccount();
  await expect(
    mailApi.addImapAccount({ email: "you@example.com", password: "x", imap: {} as never }),
  ).rejects.toThrow();
  await expect(mailApi.addOutlookAccount()).rejects.toThrow();
  await expect(mailApi.addAccount("you@example.com")).rejects.toThrow();

  expect(send.mock.calls.map(([, event, p]) => [event, p.provider, p.reason])).toEqual([
    ["mailbox_connect_failed", "gmail", "cancelled"],
    ["mailbox_connect_failed", "imap", "auth"],
    ["mailbox_connect_failed", "outlook", "other"],
    ["mailbox_connect_failed", "gmail", "cancelled"],
  ]);
});

it("counts an archive, not a move or Junk", async () => {
  await load();
  const { mailApi } = await import("./mail/api.ts");
  invoke.mockResolvedValue({ ok: true });
  const thread = { accountId: "a", threadId: "t" };
  await mailApi.modifyThread({ ...thread, removeLabelIds: ["INBOX"] });
  await mailApi.modifyThread({ ...thread, addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] });
  await mailApi.modifyThread({ ...thread, addLabelIds: ["Label_7"], removeLabelIds: ["INBOX"] });
  await mailApi.modifyMessage({ accountId: "a", messageId: "m", addLabelIds: ["STARRED"] });
  expect(JSON.parse(storage.get("otter:usage-day") ?? "")).toMatchObject({
    counts: { archived: 1, labelled: 1, starred: 1 },
  });
});

it("keeps a more recent opt-out when the initial settings reply arrives late", async () => {
  const { track } = await load("pending");
  listeners.get("settings:changed")!({ usageAnalytics: false });
  resolveStartup({ usageAnalytics: true });
  await startup;
  track("command_run", { command: "compose" });
  expect(send).not.toHaveBeenCalled();
});

it("waits for the opt-in write before sending, even if a settings event arrives first", async () => {
  const { chooseUsage, track } = await load(false);
  let commit!: (settings: { usageAnalytics: true }) => void;
  invoke.mockReturnValueOnce(
    new Promise((resolve) => {
      commit = resolve;
    }),
  );
  const choosing = chooseUsage(true, "setup");
  listeners.get("settings:changed")!({ usageAnalytics: true });
  track("search");
  expect(send).not.toHaveBeenCalled();
  commit({ usageAnalytics: true });
  await choosing;
  track("search");
  expect(sentEvents()).toEqual(["usage_enabled", "search"]);
});

it("never enables tracking or flushes a held event on a failed opt-in", async () => {
  const { chooseUsage, track } = await load("pending");
  track("search");
  invoke.mockRejectedValueOnce(new Error("not saved"));
  const rejected = chooseUsage(true, "setup");
  listeners.get("settings:changed")!({ usageAnalytics: true });
  await expect(rejected).rejects.toThrow("not saved");
  resolveStartup({ usageAnalytics: true });
  await startup;
  track("search");
  expect(send).not.toHaveBeenCalled();
});

it("honors an opt-out immediately even when saving fails and a stale yes follows", async () => {
  const { chooseUsage, track } = await load(true);
  invoke.mockRejectedValueOnce(new Error("not saved"));
  const rejected = chooseUsage(false, "settings");
  track("search");
  expect(stop).toHaveBeenCalledOnce();
  await expect(rejected).rejects.toThrow("not saved");
  listeners.get("settings:changed")!({ usageAnalytics: true });
  track("search");
  expect(send).not.toHaveBeenCalled();
  await chooseUsage(true, "settings");
  track("search");
  expect(sentEvents()).toEqual(["usage_enabled", "search"]);
});

it("does not revive a delayed opt-in over a later opt-out", async () => {
  const { chooseUsage, track } = await load(false);
  let commit!: (settings: { usageAnalytics: true }) => void;
  invoke.mockReturnValueOnce(
    new Promise((resolve) => {
      commit = resolve;
    }),
  );
  const enabling = chooseUsage(true, "settings");
  await chooseUsage(false, "settings");
  commit({ usageAnalytics: true });
  await enabling;
  track("search");
  expect(send).not.toHaveBeenCalled();
});

it("follows a more recent remote opt-out while an opt-in reply is in flight", async () => {
  const { chooseUsage, track } = await load(null);
  let commit!: (settings: { usageAnalytics: true }) => void;
  invoke.mockReturnValueOnce(
    new Promise((resolve) => {
      commit = resolve;
    }),
  );
  const enabling = chooseUsage(true, "settings");
  listeners.get("settings:changed")!({ usageAnalytics: true });
  listeners.get("settings:changed")!({ usageAnalytics: false });
  commit({ usageAnalytics: true });
  await enabling;
  track("search");
  expect(send).not.toHaveBeenCalled();
});
