import type { Notification } from "expo-notifications";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const listeners = new Map<string, Set<(params: unknown) => void>>();
const listAccounts = vi.fn();
const getCachedLabelIds = vi.fn();
const getMessage = vi.fn();
const getPresentedNotificationsAsync = vi.fn();
const dismissNotificationAsync = vi.fn();

vi.mock("@otter/client/bridge", () => ({
  listen: (channel: string, listener: (params: unknown) => void) => {
    let set = listeners.get(channel);
    if (!set) listeners.set(channel, (set = new Set()));
    set.add(listener);
    return () => set!.delete(listener);
  },
}));

vi.mock("@otter/extension-mail/client/api", () => ({
  mailApi: { listAccounts, getCachedLabelIds, getMessage },
}));

vi.mock("@otter/mobile/notifications", () => ({
  pushTrigger: () => null,
}));

vi.mock("expo-notifications", () => ({
  getPresentedNotificationsAsync,
  dismissNotificationAsync,
}));

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
}));

const { clearReadAlerts, followReadAlerts } = await import("./clear-read-alerts.ts");

function pushAlert(identifier: string, email: string, messageId: string): Notification {
  return {
    request: {
      identifier,
      content: {
        data: { otter: { email, messageId } },
      },
      trigger: null,
    },
  } as unknown as Notification;
}

function emit(channel: string, params?: unknown) {
  for (const listener of listeners.get(channel) ?? []) listener(params);
}

beforeEach(() => {
  listeners.clear();
  listAccounts.mockReset();
  getCachedLabelIds.mockReset();
  getMessage.mockReset();
  getPresentedNotificationsAsync.mockReset();
  dismissNotificationAsync.mockReset();
  listAccounts.mockResolvedValue([{ id: "me@gmail.test", email: "me@gmail.test" }]);
  dismissNotificationAsync.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("clearReadAlerts", () => {
  it("dismisses alerts for confirmed deletions while preserving uncached new arrivals without fetching bodies", async () => {
    getPresentedNotificationsAsync.mockResolvedValue([
      pushAlert("notif-deleted", "me@gmail.test", "m-deleted"),
      pushAlert("notif-uncached", "me@gmail.test", "m-uncached"),
      pushAlert("notif-unread", "me@gmail.test", "m-unread"),
    ]);
    getCachedLabelIds.mockImplementation(async (_accountId: string, messageId: string) => {
      if (messageId === "m-deleted") return [];
      if (messageId === "m-unread") return ["INBOX", "UNREAD"];
      return null;
    });

    await clearReadAlerts();

    expect(dismissNotificationAsync).toHaveBeenCalledTimes(1);
    expect(dismissNotificationAsync).toHaveBeenCalledWith("notif-deleted");
    expect(getMessage).not.toHaveBeenCalled();
  });

  it("subscribes to gmail:messages-deleted in followReadAlerts and dismisses alerts confirmed deleted by core", async () => {
    vi.useFakeTimers();
    let deleted = false;
    getPresentedNotificationsAsync.mockResolvedValue([
      pushAlert("notif-deleted", "me@gmail.test", "m-deleted"),
      pushAlert("notif-uncached", "me@gmail.test", "m-uncached"),
    ]);
    getCachedLabelIds.mockImplementation(async (_accountId: string, messageId: string) => {
      if (deleted && messageId === "m-deleted") return [];
      return null;
    });

    const stop = followReadAlerts();
    // Initial sweep preserves both uncached alerts.
    await vi.advanceTimersByTimeAsync(1000);
    expect(dismissNotificationAsync).not.toHaveBeenCalled();

    // Sync permanently deletes m-deleted and broadcasts gmail:messages-deleted.
    deleted = true;
    emit("gmail:messages-deleted", { accountId: "me@gmail.test", messageIds: ["m-deleted"] });
    await vi.advanceTimersByTimeAsync(1000);

    expect(dismissNotificationAsync).toHaveBeenCalledTimes(1);
    expect(dismissNotificationAsync).toHaveBeenCalledWith("notif-deleted");
    expect(getMessage).not.toHaveBeenCalled();
    stop();
  });

  it("preserves an unread alert when a deleted message ID is re-synced as unread before the debounced sweep runs", async () => {
    vi.useFakeTimers();
    const labelsById = new Map<string, string[] | null>([["m-resynced", null]]);
    getPresentedNotificationsAsync.mockResolvedValue([
      pushAlert("notif-resynced", "me@gmail.test", "m-resynced"),
    ]);
    getCachedLabelIds.mockImplementation(
      async (_accountId: string, messageId: string) => labelsById.get(messageId) ?? null,
    );

    const stop = followReadAlerts();
    await vi.advanceTimersByTimeAsync(1000);
    expect(dismissNotificationAsync).not.toHaveBeenCalled();

    // Core records a deletion and broadcasts gmail:messages-deleted...
    labelsById.set("m-resynced", []);
    emit("gmail:messages-deleted", { accountId: "me@gmail.test", messageIds: ["m-resynced"] });

    // ...then before the 1s debounce expires, the same ID is re-synced as unread (clearing core's deletion marker).
    await vi.advanceTimersByTimeAsync(500);
    labelsById.set("m-resynced", ["INBOX", "UNREAD"]);
    emit("gmail:mail-changed");

    await vi.advanceTimersByTimeAsync(1000);
    expect(dismissNotificationAsync).not.toHaveBeenCalled();
    expect(getMessage).not.toHaveBeenCalled();
    stop();
  });
});
