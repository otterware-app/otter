import { answering } from "@otter/runtime/testing";
import { gate as makeGate } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  applyMutation,
  type AgentStore,
  type AgentSyncRequest,
  type AgentSyncResponse,
} from "@otter/contracts/agent-sync";
import type { MailAccount } from "@otter/contracts/mail-model";

/** The relay's store, as apps/otter-server keeps it, for every device of the account. */
const relay = {
  entries: new Map<string, { version: number; value: unknown }>(),
  head: 0,
  clients: new Map<string, number>(),
  /** Mailboxes linked with proof, by address. */
  linked: new Set<string>(),
  down: false,
};

const relayStore: AgentStore = {
  get: (key) => Effect.sync(() => structuredClone(relay.entries.get(key)?.value)),
  set: (key, value) =>
    Effect.sync(
      () => void relay.entries.set(key, { version: ++relay.head, value: structuredClone(value) }),
    ),
  turns: () => Effect.sync(() => []),
  removeTurns: () => Effect.sync(() => {}),
  deviceKeys: () => Effect.sync(() => []),
  secretKeys: () => Effect.sync(() => []),
};

function exchange({ client, since, mutations }: AgentSyncRequest): AgentSyncResponse {
  const last = relay.clients.get(client) ?? 0;
  for (const { id, mutation } of mutations)
    if (id > last) Effect.runSync(applyMutation(relayStore, mutation));
  relay.clients.set(client, Math.max(last, ...mutations.map((m) => m.id)));
  const changes = [...relay.entries.entries()]
    .filter(([, e]) => e.version > since)
    .sort(([, a], [, b]) => a.version - b.version)
    .map(([key, { value }]) => ({ key, value }));
  return {
    version: relay.head,
    lastMutationId: relay.clients.get(client)!,
    changes: structuredClone(changes),
    more: false,
  };
}

class RelayError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

let beforeListing: (() => Promise<void>) | undefined;
const account = { user: { id: "u1" } as { id: string } | null };

vi.mock("@otter/runtime/identity/otter-account", () => ({
  RelayError,
  OTTER_SIGNED_OUT_MESSAGE: "Signed out",
  getOtterUser: () => account.user,
  onOtterAccountChange: () => {},
  relayRequest: answering(async (method: string, route: string, body: unknown) => {
    if (relay.down) throw new RelayError(0, "offline");
    if (route === "/v1/agent-sync") return exchange(structuredClone(body as AgentSyncRequest));
    const email = decodeURIComponent(route.split("/")[3]?.split("?")[0] ?? "");
    if (method === "PUT") relay.linked.add(email);
    if (method === "DELETE") relay.linked.delete(email);
    if (method === "GET") await beforeListing?.();
    if (method === "GET")
      return { accounts: [...relay.linked].map((e) => ({ email: e, provider: "gmail" })) };
    return null;
  }),
}));
vi.mock("@otter/runtime/modules", () => ({ runs: () => true, followUiPreferences: () => {} }));
vi.mock("@otter/extension-mail/core/visibility", () => ({ turnedOffMailboxes: () => new Set() }));
vi.mock("@otter/extension-mail/core/sync/mail-sync", () => ({
  followMailboxArrangement: () => {},
}));
/** Who's signed in, by device. */
const signedIn = new Map<string, Set<string>>();
let current = "";
vi.mock("@otter/runtime/connections/sign-in-state", () => ({
  isSignedIn: (a: MailAccount | string) =>
    signedIn.get(current)?.has(typeof a === "string" ? a : a.id) ?? false,
}));

/** A device of the account: its own database and files, and its own copy of core. */
async function device(name: string) {
  vi.resetModules();
  current = name;
  signedIn.set(name, new Set());
  const database = new DatabaseSync(":memory:");
  const files = new Map<string, string>();
  const { setPlatform } = await import("@otter/runtime/platform");
  const kv = new Map<string, string>();
  vi.doMock("@otter/extension-mail/core/storage/mail-store", () => ({
    getKv: (key: string) => kv.get(key) ?? null,
    setKv: (key: string, value: string) => void kv.set(key, value),
    addressList: () => [],
  }));
  setPlatform({
    broadcast: () => {},
    log: () => {},
    deviceName: name,
    database: () => database,
    files: {
      read: async (file: string) =>
        files.has(file) ? new TextEncoder().encode(files.get(file)) : null,
      write: async (file: string, data: Uint8Array | string) => void files.set(file, String(data)),
      remove: async (file: string) => void files.delete(file),
    },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    google: { getIdToken: async () => "google-id-token" },
  } as never);
  const sync = await import("@otter/runtime/identity/account-sync");
  const preferences = await import("@otter/runtime/preferences/preferences");
  const settings = await import("@otter/runtime/preferences/settings-store");
  const accounts = await import("@otter/runtime/connections/account-store");
  const mailboxes = await import("@otter/runtime/connections/linked-accounts");
  const remove = (id: string) => accounts.removeAccount(id);
  sync.onArrived("mailbox", () => void Effect.runPromise(mailboxes.followMailboxes(remove)));
  const on = async <T>(work: () => Promise<T>): Promise<T> => {
    current = name;
    return work();
  };
  return {
    name,
    files,
    sync,
    preferences,
    settings,
    accounts,
    mailboxes,
    on,
    /** Signs in to a mailbox here, as adding it does. */
    add: (mailbox: MailAccount) =>
      on(async () => {
        signedIn.get(name)!.add(mailbox.id);
        await Effect.runPromise(accounts.addAccount(mailbox));
        await Effect.runPromise(mailboxes.accountAdded(mailbox));
      }),
    /** Exchanges with the relay, then lets what followed the copy settle. */
    catchUp: () =>
      on(async () => {
        await Effect.runPromise(sync.syncAccountData());
        await vi.runAllTimersAsync();
        await Effect.runPromise(preferences.followPreferences);
        await Effect.runPromise(mailboxes.followMailboxes(remove));
      }),
  };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  relay.entries.clear();
  relay.clients.clear();
  relay.linked.clear();
  relay.head = 0;
  beforeListing = undefined;
  relay.down = false;
  account.user = { id: "u1" };
});

describe("the account's preferences", () => {
  it("uses the account's old theme ahead of a device import and keeps it across appearance changes", async () => {
    Effect.runSync(relayStore.set("pref/otter:theme:light", "grove"));
    Effect.runSync(relayStore.set("pref/otter:theme:dark", "ocean"));
    Effect.runSync(relayStore.set("pref/otter:theme-source", "dark"));
    const mac = await device("mac");
    mac.files.set("ui-preferences.json", JSON.stringify({ "otter:theme": "device" }));
    await mac.catchUp();
    await mac.on(() =>
      Effect.runPromise(mac.preferences.changeUiPreference("otter:theme-source", "light")),
    );
    await mac.catchUp();
    expect(Effect.runSync(relayStore.get("pref/otter:theme"))).toBe("ocean");
    const other = await device("other");
    await other.catchUp();
    expect(await Effect.runPromise(other.preferences.readUiPreferences())).toEqual({
      "otter:theme-source": "light",
      "otter:theme": "ocean",
    });
  });

  it("follow the account to each device, one preference at a time", async () => {
    const mac = await device("mac");
    const rules = [{ key: "mod+p", command: "label.move:Projects" }];
    await mac.on(() =>
      Effect.runPromise(mac.preferences.changeUiPreference("otter:theme", "ocean")),
    );
    await mac.on(() =>
      Effect.runPromise(mac.settings.changeSettings({ notificationsMode: "off" })),
    );
    await mac.on(() => Effect.runPromise(mac.preferences.changeKeybindings(rules)));
    await mac.catchUp();

    const iphone = await device("iphone");
    await iphone.catchUp();
    await iphone.catchUp();
    expect(
      await iphone.on(() => Effect.runPromise(iphone.preferences.readUiPreferences())),
    ).toMatchObject({
      "otter:theme": "ocean",
    });
    expect(
      (await iphone.on(() => Effect.runPromise(iphone.settings.readSettings))).notificationsMode,
    ).toBe("off");
    expect(await iphone.on(() => Effect.runPromise(iphone.preferences.readBindings))).toEqual({
      rules,
    });
  });

  it("never lose another device's choice to one made offline", async () => {
    const mac = await device("mac");
    await mac.on(() =>
      Effect.runPromise(mac.preferences.changeUiPreference("otter:theme", "ocean")),
    );
    await mac.catchUp();
    const iphone = await device("iphone");
    await iphone.catchUp();

    // The Mac is offline while it changes the contrast; the iPhone changes the theme meanwhile.
    relay.down = true;
    await mac.on(() =>
      Effect.runPromise(mac.preferences.changeUiPreference("otter:contrast", "more")),
    );
    relay.down = false;
    await iphone.on(() =>
      Effect.runPromise(iphone.preferences.changeUiPreference("otter:theme", "forest")),
    );
    await iphone.catchUp();
    await mac.catchUp();
    await iphone.catchUp();

    for (const each of [mac, iphone])
      expect(
        await each.on(() => Effect.runPromise(each.preferences.readUiPreferences())),
      ).toMatchObject({
        "otter:theme": "forest",
        "otter:contrast": "more",
      });
  });
});

describe("the account's mailboxes", () => {
  const gmail = (email: string, extra: Partial<MailAccount> = {}): MailAccount => ({
    id: email,
    email,
    name: "Robin",
    ...extra,
  });

  it("follow the account to each device, signed out there, with what their sign-in was granted", async () => {
    const mac = await device("mac");
    await mac.add(gmail("me@gmail.test", { color: "#f00" }));
    // Signed in only for its calendar: not a mailbox.
    await mac.add(gmail("work@example.test", { services: ["calendar"] }));
    await mac.catchUp();

    const iphone = await device("iphone");
    await iphone.catchUp();
    const there = await iphone.on(() => Effect.runPromise(iphone.accounts.listAccounts()));
    expect(there.map((a) => [a.email, a.color, a.services])).toEqual([
      ["me@gmail.test", "#f00", undefined],
      ["work@example.test", undefined, ["calendar"]],
    ]);
    // Never linked from a device that isn't signed in to it.
    expect([...relay.linked].sort()).toEqual(["me@gmail.test", "work@example.test"]);
  });

  it("add the mailboxes they can read when another one's record is damaged", async () => {
    for (const [key, value] of [
      ["mailbox/broken@example.test", { provider: "gmail", addedAt: 1 }],
      ["mailbox/work@example.test", { email: "work@example.test", provider: "gmail", addedAt: 2 }],
    ] as const)
      relay.entries.set(key, { version: ++relay.head, value });
    const mac = await device("mac");
    await mac.catchUp();
    const there = await mac.on(() => Effect.runPromise(mac.accounts.listAccounts()));
    expect(there.map((account) => account.email)).toEqual(["work@example.test"]);
  });

  it("take a sign-in's grant over a record from before grants were synced, and the next one's after", async () => {
    // As the relay imported it: no grant, which reads as every service.
    relay.entries.set("mailbox/work@example.test", {
      version: ++relay.head,
      value: { email: "work@example.test", provider: "gmail", addedAt: 1 },
    });
    const mac = await device("mac");
    await mac.on(async () => {
      signedIn.get("mac")!.add("work@example.test");
      await Effect.runPromise(
        mac.accounts.addAccount(gmail("work@example.test", { services: ["calendar"] })),
      );
    });
    await mac.catchUp();
    await mac.catchUp();
    const iphone = await device("iphone");
    await iphone.catchUp();
    const services = async () =>
      (await iphone.on(() => Effect.runPromise(iphone.accounts.getAccount("work@example.test"))))
        ?.services;
    expect(await services()).toEqual(["calendar"]);

    // Mail allowed too: every service, which a device still signed in for less never narrows.
    await mac.add(gmail("work@example.test"));
    await mac.catchUp();
    const laptop = await device("laptop");
    await laptop.on(async () => {
      signedIn.get("laptop")!.add("work@example.test");
      await Effect.runPromise(
        laptop.accounts.addAccount(gmail("work@example.test", { services: ["calendar"] })),
      );
    });
    await laptop.catchUp();
    await laptop.catchUp();
    await iphone.catchUp();
    expect(await services()).toBeUndefined();
  });

  it("carry an IMAP mailbox's signature, other addresses and their mailboxes, and changes to them", async () => {
    const imap = {
      username: "me",
      imap: { host: "imap.fastmail.test", port: 993, security: "tls" as const },
      smtp: { host: "smtp.fastmail.test", port: 587, security: "starttls" as const },
    };
    const mac = await device("mac");
    await mac.add({
      id: "me@fastmail.test",
      email: "me@fastmail.test",
      name: "Me",
      provider: "imap",
      imap,
      signature: "<p>Me</p>",
      sendAs: ["me@riverbank.example"],
      aliasMailboxes: [{ address: "me@riverbank.example", name: "River" }],
    });
    await mac.catchUp();
    const iphone = await device("iphone");
    await iphone.catchUp();
    expect(
      await iphone.on(() => Effect.runPromise(iphone.accounts.getAccount("me@fastmail.test"))),
    ).toMatchObject({
      provider: "imap",
      imap,
      signature: "<p>Me</p>",
      sendAs: ["me@riverbank.example"],
      aliasMailboxes: [{ address: "me@riverbank.example", name: "River" }],
    });

    await iphone.on(async () => {
      const updated = await Effect.runPromise(
        iphone.accounts.updateAccount("me@fastmail.test", {
          displayName: "Fastmail",
        }),
      );
      await Effect.runPromise(iphone.mailboxes.accountEdited(updated, ["displayName"]));
    });
    await iphone.catchUp();
    await mac.catchUp();
    expect(
      (await mac.on(() => Effect.runPromise(mac.accounts.getAccount("me@fastmail.test"))))
        ?.displayName,
    ).toBe("Fastmail");
  });

  it("leave every device when one removes it, and come back when one adds it again", async () => {
    const mac = await device("mac");
    await mac.add(gmail("me@gmail.test"));
    await mac.catchUp();
    const iphone = await device("iphone");
    await iphone.catchUp();
    expect(await iphone.on(() => Effect.runPromise(iphone.accounts.listAccounts()))).toHaveLength(
      1,
    );

    await mac.on(async () => {
      await Effect.runPromise(mac.accounts.removeAccount("me@gmail.test"));
      await Effect.runPromise(mac.mailboxes.accountRemoved("me@gmail.test"));
    });
    await mac.catchUp();
    await iphone.catchUp();
    expect(await iphone.on(() => Effect.runPromise(iphone.accounts.listAccounts()))).toEqual([]);
    expect(relay.linked.size).toBe(0);

    await iphone.add(gmail("me@gmail.test"));
    await iphone.catchUp();
    await mac.catchUp();
    expect(
      (await mac.on(() => Effect.runPromise(mac.accounts.listAccounts()))).map((a) => a.email),
    ).toEqual(["me@gmail.test"]);
  });

  it("does not start a deferred mailbox link or removal under a replacement identity", async () => {
    const mac = await device("mac");
    const add = mac.mailboxes.accountAdded(gmail("former@gmail.test"));
    const remove = mac.mailboxes.accountRemoved("current@gmail.test");
    relay.linked.add("current@gmail.test");
    account.user = { id: "u2" };
    await mac.on(() => Effect.runPromise(Effect.all([add, remove])));
    await mac.catchUp();
    expect([...relay.linked]).toEqual(["current@gmail.test"]);
    expect([...relay.entries.keys()].filter((k) => k.startsWith("mailbox/"))).toEqual([]);
  });

  it("ignores an old mailbox list after switching Otter accounts", async () => {
    const mac = await device("mac");
    const started = makeGate();
    const gate = makeGate();
    beforeListing = () => {
      started.resolve();
      return gate.promise;
    };
    relay.linked.add("old@gmail.test");
    const linking = mac.on(() => Effect.runPromise(mac.mailboxes.linkMailboxes()));
    await started.promise;
    account.user = { id: "u2" };
    gate.resolve();
    await linking;
    expect([...Effect.runSync(mac.mailboxes.linkedAccountIds)]).toEqual([]);
  });

  it("go to the account a device signs in to, when added before it", async () => {
    account.user = null;
    const mac = await device("mac");
    await mac.add(gmail("me@gmail.test"));
    account.user = { id: "u1" };
    await mac.catchUp();
    await mac.on(() => Effect.runPromise(mac.mailboxes.linkMailboxes()));
    expect(relay.entries.get("mailbox/me@gmail.test")?.value).toMatchObject({
      email: "me@gmail.test",
    });
    expect([...relay.linked]).toEqual(["me@gmail.test"]);
  });
});
