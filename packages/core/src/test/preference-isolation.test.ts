import { ProviderSignedOut } from "@otter/contracts/failures";
import * as S from "effect/Schema";
import { storedMutation } from "@otter/runtime/identity/outbox";
import { answering } from "@otter/runtime/testing";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { UI_PREFERENCE_FIELDS as fields } from "@otter/contracts/operations";
import { prefKey, type AgentSyncRequest } from "@otter/contracts/agent-sync";
import {
  accountDataId,
  mutate,
  openAccountSync,
  selectAccountData,
  syncAccountData,
} from "@otter/runtime/identity/account-sync";

import {
  forgetSession,
  loadOtterAccount,
  relayRequest,
  SESSION_SECRET,
  signInWithSession,
  signOut,
} from "@otter/runtime/identity/otter-account";
import { keybindings, preferences, settingsApi } from "@otter/runtime/preferences/operations";
import {
  followPreferences,
  readUiPreferences,
  onUiPreferencesChanged,
} from "@otter/runtime/preferences/preferences";
import { openPreferences } from "@otter/runtime/preferences/start";
import { setPlatform, type Platform } from "@otter/runtime/platform";
import { followMailPreferences } from "@otter/extension-mail/core/preferences";
import { followMailboxArrangement } from "@otter/extension-mail/core/sync/mail-sync";
import { followAliasMailApart } from "@otter/extension-mail/core/accounts/alias-mailboxes";

const readMutation = S.decodeUnknownSync(storedMutation);
const user = (id: string) => ({ id, email: id + "@example.test", name: null, picture: null });
const sent: AgentSyncRequest[] = [];

vi.mock("@otter/runtime/identity/relay-transport", () => ({
  request: answering(
    async (_method: string, route: string, opts: { token: string; body: AgentSyncRequest }) => {
      if (route === "/v1/me") return { user: user(opts.token) };
      if (route === "/v1/agent-sync") {
        sent.push(opts.body);
        return {
          lastMutationId: opts.body.mutations.at(-1)?.id ?? 0,
          version: 1,
          changes: [],
          more: false,
        };
      }
      throw new ProviderSignedOut({ status: 401, message: "Session expired" });
    },
  ),
}));
vi.mock("@otter/extension-mail/core/sync/mail-sync", () => ({ followMailboxArrangement: vi.fn() }));
vi.mock("@otter/extension-mail/core/accounts/alias-mailboxes", () => ({
  followAliasMailApart: vi.fn(),
}));

const favorite = "assistant:favorite-models";
const hidden = "assistant:hidden-models";
const personal = {
  [favorite]: '["private:favorite"]',
  [hidden]: '["private:hidden"]',
  "mail:mailboxes": '{"off":["private@example.test"]}',
  "mail:alias-mail-apart": '["private@example.test"]',
  "mail:custom-mailboxes": '[{"name":"Private"}]',
  "mail:sidebar": '{"own":{"private@example.test":{}}}',
  "calendar:teams": '[{"members":[{"email":"private@example.test"}]}]',
  "calendar:off": '["private@example.test"]',
  "calendar:shown": '{"private@example.test":true}',
  "calendar:colors": '{"private@example.test":"red"}',
  "calendar:default-calendar": "private@example.test",
  "calendar:meetings-by-default": '["private@example.test"]',
  "otter:themes:v1": '[{"label":"Private"}]',
  "otter:theme": "private",
};
const rules = [{ key: "mod+p", command: "label.move:Private" }];

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
  sent.length = 0;
  vi.clearAllMocks();
  vi.useRealTimers();
});

async function fixture(installed = false) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const database = new DatabaseSync(":memory:");
  const files = new Map<string, string>();
  const secrets = new Map<string, string>();
  if (installed) {
    secrets.set(SESSION_SECRET, JSON.stringify({ token: "a", user: user("a") }));
    files.set(
      "ui-preferences.json",
      JSON.stringify({
        ...personal,
        [fields.owner]: "old",
        "otter:labs:local": "local",
        "search:recent": "private",
      }),
    );
    files.set(
      "settings.json",
      JSON.stringify({ launchAtLogin: false, usageAnalytics: true, readLanguages: ["fr"] }),
    );
    files.set("keybindings.json", JSON.stringify(rules));
  }
  const queued = () =>
    database
      .prepare("SELECT mutation FROM agent_outbox ORDER BY id")
      .all()
      .map((row) => readMutation(JSON.parse(String(row.mutation))));
  const broadcast = vi.fn();
  const host = {
    kind: "desktop",
    database: () => database,
    relaySession: "bearer",
    log: vi.fn(),
    broadcast,
    files: {
      read: async (name: string) =>
        files.has(name) ? new TextEncoder().encode(files.get(name)) : null,
      write: async (name: string, data: string) => void files.set(name, data),
      remove: async (name: string) => void files.delete(name),
    },
    secrets: {
      get: async (name: string) => secrets.get(name) ?? null,
      set: async (name: string, data: string) => void secrets.set(name, data),
      delete: async (name: string) => void secrets.delete(name),
    },
  };
  let close: (() => Promise<void>) | undefined;
  async function open() {
    await close?.();
    setPlatform({ ...host } as unknown as Platform);
    const stop = openAccountSync();
    const stopMail = followMailPreferences();
    const scope = Scope.makeUnsafe();
    close = async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      stopMail();
      await Effect.runPromise(stop());
      forgetSession();
    };
    await Effect.runPromise(loadOtterAccount(selectAccountData));
    const api = await Effect.runPromise(openPreferences);
    await Effect.runPromise(Scope.provide(api.follow, scope));
  }
  cleanup.push(async () => {
    await close?.();
    database.close();
  });
  await open();
  return { database, files, broadcast, queued, open };
}

const readKeys = () => Effect.runPromise(keybindings.read());
const settings = () => Effect.runPromise(settingsApi.get());
const follow = () => Effect.runPromise(followPreferences);
const expire = () =>
  expect(Effect.runPromise(relayRequest("GET", "/expired"))).rejects.toMatchObject({
    status: 401,
  });

it("opens with a damaged preference, keeping the others and its bytes", async () => {
  const { database, open } = await fixture(true);
  await Effect.runPromise(
    mutate([
      { op: "pref.set", name: "keybindings", value: rules },
      { op: "pref.set", name: hidden, value: "[]" },
      { op: "pref.set", name: favorite, value: '["kept"]' },
    ]),
  );
  const damage = database.prepare("UPDATE agent_entries SET value = ? WHERE key = ?");
  for (const name of ["keybindings", hidden]) damage.run('{"x":', prefKey(name));
  await open();
  const shown = await Effect.runPromise(readUiPreferences());
  expect(shown[favorite]).toBe('["kept"]');
  // The device's own copy stands in for the damaged one.
  expect(shown[hidden]).toBe(personal[hidden]);
  expect(
    database.prepare("SELECT value FROM agent_entries WHERE key = ?").get(prefKey(hidden)),
  ).toEqual({ value: '{"x":' });
});

it("imports an installed profile once and never queues it for the next account, even after restart", async () => {
  const { files, queued, open } = await fixture(true);
  const original = new Map(files);
  const first = accountDataId()!;
  expect(await Effect.runPromise(readUiPreferences())).toEqual(personal);
  await Effect.runPromise(mutate([{ op: "pref.set", name: favorite, value: '["a:newer"]' }]));
  await follow();
  expect(await Effect.runPromise(readUiPreferences())).toEqual({
    ...personal,
    [favorite]: '["a:newer"]',
  });
  expect(queued()).toContainEqual({
    op: "pref.set",
    name: hidden,
    value: personal[hidden],
    missing: true,
  });
  expect(queued()).toContainEqual({
    op: "pref.set",
    name: "keybindings",
    value: rules,
    missing: true,
  });
  expect(queued()).toContainEqual({
    op: "pref.set",
    name: "settings:usageAnalytics",
    value: true,
    missing: true,
  });
  expect(JSON.stringify(queued())).not.toMatch(
    /\$owner|\$canImport|search:recent|labs:local|launchAtLogin/,
  );
  await Effect.runPromise(syncAccountData());
  expect(sent[0]!.mutations.length).toBeGreaterThan(0);
  expect(files).toEqual(original);
  await Effect.runPromise(signInWithSession("b"));
  const second = accountDataId()!;
  expect(second).not.toBe(first);
  await follow();
  expect(await Effect.runPromise(readUiPreferences())).toEqual({});
  expect(await readKeys()).toEqual({ rules: null });
  expect(await settings()).toMatchObject({
    usageAnalytics: null,
    readLanguages: [],
    launchAtLogin: false,
  });
  expect(queued()).toEqual([]);
  const ui = await Effect.runPromise(preferences.getUi());
  expect(ui).toEqual({ [fields.owner]: second, [fields.canImport]: "false" });
  await expect(
    Effect.runPromise(
      preferences.setUi({ owner: first, key: favorite, value: personal[favorite] }),
    ),
  ).rejects.toThrow("account changed");
  await Effect.runPromise(
    preferences.setUi({ owner: second, key: hidden, value: personal[hidden], missing: true }),
  );
  await Effect.runPromise(syncAccountData());
  expect(sent.at(-1)!.mutations).toEqual([]);
  await Effect.runPromise(preferences.setUi({ owner: second, key: hidden, value: '["b:own"]' }));
  await open();
  await follow();
  expect(accountDataId()).toBe(second);
  expect(await Effect.runPromise(readUiPreferences())).toEqual({ [hidden]: '["b:own"]' });
  expect(queued()).toEqual([{ op: "pref.set", name: hidden, value: '["b:own"]' }]);
});

it("keeps standalone choices separate from account edits and restores unsent edits after a 401", async () => {
  const { files, queued, open } = await fixture();
  await Effect.runPromise(
    preferences.setUi({ owner: null, key: "mail:sidebar", value: "desktop" }),
  );
  await Effect.runPromise(settingsApi.set({ notificationsMode: "off", launchAtLogin: false }));
  await Effect.runPromise(keybindings.write({ rules: [{ key: "mod+b", command: "desktop" }] }));
  const device = new Map(files);
  expect(queued()).toEqual([]);
  await Effect.runPromise(signInWithSession("a"));
  const owner = accountDataId()!;
  await follow();
  expect(queued()).toContainEqual({
    op: "pref.set",
    name: "mail:sidebar",
    value: "desktop",
    missing: true,
  });
  await Effect.runPromise(preferences.setUi({ owner, key: favorite, value: personal[favorite] }));
  await Effect.runPromise(
    preferences.setUi({ owner, key: "mail:sidebar", value: personal["mail:sidebar"] }),
  );
  await Effect.runPromise(settingsApi.set({ notificationsMode: "all", usageAnalytics: true }));
  await Effect.runPromise(keybindings.write({ rules }));
  const pending = queued();
  expect(files).toEqual(device);
  await expire();
  expect(accountDataId()).toBe(owner);
  expect(await Effect.runPromise(readUiPreferences())).toEqual({ "mail:sidebar": "desktop" });
  expect(await settings()).toMatchObject({
    notificationsMode: "off",
    usageAnalytics: null,
    launchAtLogin: false,
  });
  expect(await readKeys()).toEqual({ rules: [{ key: "mod+b", command: "desktop" }] });
  await open();
  await Effect.runPromise(signInWithSession("a"));
  expect(accountDataId()).toBe(owner);
  expect(await Effect.runPromise(readUiPreferences())).toMatchObject({
    [favorite]: personal[favorite],
    "mail:sidebar": personal["mail:sidebar"],
  });
  expect(await readKeys()).toEqual({ rules });
  expect(await settings()).toMatchObject({
    notificationsMode: "all",
    usageAnalytics: true,
    launchAtLogin: false,
  });
  expect(queued()).toEqual(pending);
  await expire();
  await Effect.runPromise(signOut());
  await Effect.runPromise(signInWithSession("b"));
  await follow();
  expect(await Effect.runPromise(readUiPreferences())).toEqual({});
  expect(await settings()).toMatchObject({
    notificationsMode: "inbox",
    usageAnalytics: null,
    launchAtLogin: false,
  });
  expect(await readKeys()).toEqual({ rules: null });
  expect(queued()).toEqual([]);
  expect(files).toEqual(device);
});

it("removes account-specific mailbox and calendar arrangement before the next account sync", async () => {
  const { broadcast } = await fixture();
  await Effect.runPromise(signInWithSession("a"));
  const owner = accountDataId()!;
  for (const key of ["mail:mailboxes", "mail:alias-mail-apart", "calendar:off"] as const) {
    await Effect.runPromise(preferences.setUi({ key, owner, value: personal[key] }));
  }
  expect(followMailboxArrangement).toHaveBeenLastCalledWith(personal["mail:mailboxes"]);
  expect(followAliasMailApart).toHaveBeenLastCalledWith(personal["mail:alias-mail-apart"]);
  const changed = vi.fn();
  const off = onUiPreferencesChanged(changed);
  broadcast.mockClear();
  try {
    await Effect.runPromise(signInWithSession("b"));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith({}));
    expect(followMailboxArrangement).toHaveBeenLastCalledWith(undefined);
    expect(followAliasMailApart).toHaveBeenLastCalledWith(undefined);
    expect(broadcast).toHaveBeenCalledWith(
      "preferences:uiChanged",
      expect.not.objectContaining({ "calendar:off": expect.anything() }),
    );
  } finally {
    off();
  }
});

it("preserves unrelated installed fields on disk without importing them", async () => {
  const { files, open, queued } = await fixture();
  files.set(
    "ui-preferences.json",
    JSON.stringify({
      "otter:labs:local": "local",
      "otter:theme:light": "grove",
      "otter:theme:dark": "ocean",
    }),
  );
  await open();
  await Effect.runPromise(preferences.setUi({ owner: null, key: favorite, value: "desktop" }));
  expect(JSON.parse(files.get("ui-preferences.json")!)).toEqual({
    "otter:labs:local": "local",
    "otter:theme": "grove",
    [favorite]: "desktop",
  });
  await Effect.runPromise(signInWithSession("a"));
  await follow();
  expect(await Effect.runPromise(readUiPreferences())).toEqual({
    [favorite]: "desktop",
    "otter:theme": "grove",
  });
  expect(JSON.stringify(queued())).not.toMatch(/otter:labs:local|otter:theme:(light|dark)/);
});

it("ignores an older bootstrap and refuses local settings or transport metadata as UI writes", async () => {
  const { queued } = await fixture();
  await Effect.runPromise(signInWithSession("a"));
  const owner = accountDataId()!;
  await Effect.runPromise(preferences.setUi({ key: favorite, value: "explicit", owner }));
  await Effect.runPromise(
    preferences.setUi({ key: favorite, value: "bootstrap", owner, missing: true }),
  );
  for (const key of [
    fields.owner,
    fields.canImport,
    "settings:usageAnalytics",
    "keybindings",
    "otter:labs:local",
  ]) {
    await expect(
      Effect.runPromise(preferences.setUi({ key, owner, value: "unsafe" })),
    ).rejects.toThrow("Invalid UI preference");
  }
  expect(await Effect.runPromise(readUiPreferences())).toEqual({ [favorite]: "explicit" });
  expect(queued()).toEqual([{ op: "pref.set", name: favorite, value: "explicit" }]);
});

it("rejects a delayed label shortcut write and read after the owner has changed", async () => {
  const { queued, files } = await fixture();
  await Effect.runPromise(signInWithSession("a"));
  const owner = accountDataId()!;
  const write = keybindings.write({ owner, rules });
  const read = keybindings.read({ owner });
  await Effect.runPromise(signInWithSession("b"));
  const own = [{ key: "mod+t", command: "label.move:Current" }];
  await Effect.runPromise(keybindings.write({ owner: accountDataId(), rules: own }));
  await expect(Effect.runPromise(write)).rejects.toThrow("account changed");
  await expect(Effect.runPromise(read)).rejects.toThrow("account changed");
  await expect(Effect.runPromise(keybindings.write({ owner: null, rules }))).rejects.toThrow(
    "account changed",
  );
  expect(await readKeys()).toEqual({ rules: own });
  expect(queued()).toEqual([{ op: "pref.set", name: "keybindings", value: own }]);
  expect(files.has("keybindings.json")).toBe(false);
});
