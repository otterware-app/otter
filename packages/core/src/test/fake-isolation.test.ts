import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vite-plus/test";
import { createLabel, listLabelNames } from "@otter/extension-mail/core/providers/gmail/labels";
import { addAccount } from "@otter/runtime/connections/account-store";
import { listDevices, signOutDevice, relayRequest } from "@otter/runtime/identity/otter-account";
import { hostLayer } from "@otter/runtime/host";
import type { SqlDatabase } from "@otter/runtime/platform";
import { DEMO_ACCOUNTS } from "@otter/shared/demo-mailboxes";
import { startCore } from "../core.ts";
import { withFakeServices } from "../fake/index.ts";

async function start(deviceName: string) {
  const database = new DatabaseSync(":memory:");
  const files = new Map<string, Uint8Array>();
  const secrets = new Map<string, string>();
  const unused = () => {
    throw new Error("Unexpected host call");
  };
  const host = await withFakeServices({
    kind: "desktop",
    deviceName,
    appVersion: "test",
    database: () => database as unknown as SqlDatabase,
    files: {
      read: async (key) => files.get(key) ?? null,
      write: async (key, value) => {
        files.set(key, typeof value === "string" ? new TextEncoder().encode(value) : value);
      },
      remove: async (key) => {
        files.delete(key);
      },
      list: async () => [],
    },
    secrets: {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => {
        secrets.set(key, value);
      },
      delete: async (key) => {
        secrets.delete(key);
      },
    },
    request: unused,
    connect: unused,
    google: {
      addAccount: unused,
      getAccessToken: unused,
      isSignedIn: unused,
      getIdToken: unused,
      cancelSignIn: unused,
      removeTokens: unused,
      load: unused,
    },
    userFiles: { open: unused, pick: unused, save: unused },
    relayUrl: "",
    relaySession: "bearer",
    log() {},
    broadcast() {},
    notify() {},
    setUnreadCount() {},
    onResume: () => () => {},
    offlineDownloads: false,
  });
  const core = await startCore(hostLayer(host, []));
  onTestFinished(async () => {
    await core.shutdown();
    database.close();
  });
  return core;
}

it("isolates Gmail labels and relay sessions across two live backends", async () => {
  const [first, second] = await Promise.all([start("First"), start("Second")]);
  const account = DEMO_ACCOUNTS[0]!.email;
  const email = "extra@example.test";
  await Promise.all([
    first.runPromise(addAccount({ id: email, email, name: "Extra" })),
    first.runPromise(createLabel(account, "First")),
    second.runPromise(createLabel(account, "Second")),
    first.runPromise(signOutDevice("demo-mac")),
  ]);
  const labels = listLabelNames(account);
  const names = async (core: typeof first) =>
    (await core.runPromise(labels)).map(({ name }) => name);
  const linked = relayRequest("GET", "/v1/accounts");
  const extra = expect.objectContaining({ email });
  expect(await first.runPromise(linked)).toMatchObject({
    accounts: expect.arrayContaining([extra]),
  });
  const firstNames = await names(first);
  expect(firstNames).toContain("First");
  expect(firstNames).not.toContain("Second");
  expect(await first.runPromise(listDevices())).toHaveLength(2);
  await first.shutdown();
  expect(await second.runPromise(linked)).toMatchObject({
    accounts: expect.not.arrayContaining([extra]),
  });
  const secondNames = await names(second);
  expect(secondNames).toContain("Second");
  expect(secondNames).not.toContain("First");
  expect(await second.runPromise(listDevices())).toHaveLength(3);
});
