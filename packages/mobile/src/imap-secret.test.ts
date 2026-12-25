import { Resources, RuntimeResources, resources } from "@otter/runtime/scope";
import {
  getImapPassword,
  loadImapPasswords,
  setImapPassword,
} from "@otter/runtime/connections/imap-passwords";
import * as Effect from "effect/Effect";
import * as accountStore from "@otter/runtime/connections/account-store";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const keychain = vi.hoisted(() => new Map<string, string>());
const bridge = vi.hoisted(() => ({
  keychainSet: vi.fn(async (_service: string, key: string, value: string) => {
    keychain.set(key, value);
  }),
  keychainDelete: vi.fn(async (_service: string, key: string) => {
    keychain.delete(key);
  }),
  keychainGet: vi.fn(async (_service: string, key: string) => keychain.get(key) ?? null),
}));
vi.mock("./native.ts", () => ({ native: bridge }));
import { keychainSecrets } from "./secrets.ts";

const id = "mail@example.test";
const key = "imap-password:" + id;
const marker = "imap-password:settings:" + id;
const imap = {
  username: "user",
  imap: { host: "first.example.test", port: 993, security: "tls" as const },
  smtp: { host: "first.example.test", port: 465, security: "tls" as const },
};
const mailbox = { id, email: id, name: "Name", imap, provider: "imap" as const };
const service = "dev.otterware.mail";
const secrets = keychainSecrets(service);

beforeEach(async () => {
  keychain.clear();
  vi.clearAllMocks();
  setTestHost({
    files: { read: async () => null, write: async () => {} },
    secrets,
  } as unknown as Platform);
  await Effect.runPromise(accountStore.addAccount(mailbox));
});

it("binds an installed raw password to the local IMAP settings on first load", async () => {
  keychain.set(key, "installed-password");
  expect(await secrets.get(key)).toBe("installed-password");
  expect(keychain.get(key)).toBe("installed-password");
  expect(JSON.parse(keychain.get(marker)!)).toMatchObject({
    settings: imap,
    generation: expect.any(String),
  });
  expect(keychain.get(marker)).not.toContain("installed-password");
  expect(await secrets.get(key)).toBe("installed-password");
  expect(bridge.keychainSet).toHaveBeenCalledTimes(1);
});

it("moves through a closed state before changing the password and rebinds every time", async () => {
  await secrets.set(key, "first");
  const original = keychain.get(marker);
  expect(bridge.keychainSet).toHaveBeenNthCalledWith(1, service, marker, "pending");
  expect(bridge.keychainSet).toHaveBeenNthCalledWith(2, service, key, "first");
  expect(bridge.keychainSet).toHaveBeenNthCalledWith(3, service, marker, original);
  await secrets.set(key, "second");
  expect(keychain.get(marker)).not.toEqual(original);
  expect(await secrets.get(key)).toBe("second");
  await secrets.delete(key);
  expect(keychain.size).toBe(0);
});

it.each(["pending", "invalid", "{}"])(
  "never adopts an interrupted or malformed marker %s",
  async (binding) => {
    keychain.set(marker, binding);
    keychain.set(key, "private");
    expect(await secrets.get(key)).toBeNull();
    expect(bridge.keychainGet).not.toHaveBeenCalledWith(service, key);
    expect(bridge.keychainSet).not.toHaveBeenCalled();
  },
);

it("does not read credentials after changing the endpoint, username or connection security", async () => {
  await secrets.set(key, "old");
  for (const settings of [
    { ...imap, username: "new" },
    { ...imap, imap: { ...imap.imap, host: "new.example.test" } },
    { ...imap, imap: { ...imap.imap, security: "starttls" as const } },
    { ...imap, smtp: { ...imap.smtp, port: 587 } },
  ]) {
    await Effect.runPromise(accountStore.addAccount({ ...mailbox, imap: settings }));
    expect(await secrets.get(key)).toBeNull();
  }
  expect(bridge.keychainGet).not.toHaveBeenCalledWith(service, key);
});

it("leaves a failed raw password update marked as incomplete", async () => {
  await secrets.set(key, "before");
  bridge.keychainSet
    .mockImplementationOnce(async (_service, key, value) => {
      keychain.set(key, value);
    })
    .mockRejectedValueOnce(new Error("locked"));
  await expect(secrets.set(key, "new")).rejects.toThrow("locked");
  expect(keychain.get(marker)).toBe("pending");
  expect(await secrets.get(key)).toBeNull();
});

it("reads and replaces the password in the phone backend across Keychain awaits", async () => {
  const backend = { current: new Resources(resources().services) };
  keychain.set(key, "installed");
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* accountStore.addAccount(structuredClone(mailbox));
      yield* loadImapPasswords();
      expect(getImapPassword(id)).toBe("installed");
      yield* setImapPassword(id, "renewed");
      expect(getImapPassword(id)).toBe("renewed");
    }).pipe(Effect.provideService(RuntimeResources, backend)),
  );
  expect(keychain.get(key)).toBe("renewed");
  expect(JSON.parse(keychain.get(marker)!)).toMatchObject({ settings: imap });
});

it("stops a Keychain write when the backend closes during the pending marker", async () => {
  const owner = resources();
  bridge.keychainSet.mockImplementationOnce(async () => {
    owner.active = false;
  });
  await expect(secrets.set(key, "new")).rejects.toThrow("The mailbox settings changed.");
  expect(bridge.keychainSet).toHaveBeenCalledExactlyOnceWith(service, marker, "pending");
});
