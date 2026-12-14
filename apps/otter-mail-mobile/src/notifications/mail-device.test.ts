import { expect, it, vi } from "vite-plus/test";
import { pushMailboxes } from "./mail-device.ts";

vi.mock("@otter/mobile/native", () => ({}));
vi.mock("@otter/mobile/notifications", () => ({}));
vi.mock("expo-notifications", () => ({}));
vi.mock("react-native", () => ({}));

it("excludes shared mailboxes from push even when the relay has a matching address", () => {
  const owner = "owner@example.test";
  const shared = "team@example.test";
  const accounts = [owner, shared].map((email) => ({
    email,
    id: email,
    name: email,
    provider: "outlook" as const,
    sharedVia: email === shared ? owner : undefined,
  }));
  const config = pushMailboxes(
    accounts.map((account) => ({ account, look: account, enabled: true })),
    accounts.map(({ email, provider }) => ({ email, provider, status: "ready", updatedAt: 0 })),
  );
  expect(config.accountIds).toEqual([owner]);
  expect(config.mailboxes).toEqual([owner]);
  expect(JSON.stringify(config)).not.toContain(shared);
});
