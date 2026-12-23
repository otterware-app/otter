import { DEFAULT_SETTINGS } from "@otter/contracts/settings";
import { testPort } from "@otter/client/testing";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const storage = new Map<string, string>();
const invoke = vi.fn();
const send = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("desktopBridge", { rpc: testPort(invoke), on: () => () => {} });
  invoke.mockResolvedValue({ ...DEFAULT_SETTINGS, usageAnalytics: true });
  storage.clear();
  send.mockReset();
  const { setHost } = await import("@otter/client/host");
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
    usage: {
      app: { app: "otter", platform: "mac", version: "1.2.3", channel: "stable" },
      send,
      stop: vi.fn(),
    },
  });
  const { startUsage } = await import("@otter/client/usage");
  await startUsage();
});
it("says why adding a mailbox didn't finish, never the error's text", async () => {
  const { mailApi } = await import("./api.ts");
  const { ProviderSignedOut, SignInCancelledError } = await import("@otter/contracts/failures");
  invoke.mockImplementation((channel: string, params?: { email?: string }) =>
    channel === "gmail:addAccount" && !params?.email
      ? Promise.resolve(null)
      : channel === "gmail:addImapAccount"
        ? Promise.reject(new ProviderSignedOut({ message: "you@example.com" }))
        : channel === "gmail:addOutlookAccount"
          ? Promise.reject(new Error("Something odd at imap.example.com"))
          : Promise.reject(new SignInCancelledError()),
  );
  await mailApi.addAccount();
  await expect(
    mailApi.addImapAccount({
      email: "you@example.com",
      password: "x",
      imap: {
        username: "you",
        imap: { host: "imap.example.com", port: 993, security: "tls" },
        smtp: { host: "smtp.example.com", port: 465, security: "tls" },
      },
    }),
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
  const { mailApi } = await import("./api.ts");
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
