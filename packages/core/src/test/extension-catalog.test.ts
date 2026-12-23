import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  EXTENSION_API_VERSION,
  buildCatalog,
  packExtension,
  sha256,
  verifyRelease,
  type ExtensionRelease,
} from "@otterware/sdk";
import {
  activeExtensions,
  canUpdate,
  type CatalogChange,
  type CatalogInvocation,
  type CatalogSnapshot,
} from "@otterware/sdk/host";
import {
  catalogConnections,
  catalogTools,
  createCatalog,
  type CatalogHost,
} from "@otter/runtime/catalog/operations";
import { clearCatalog } from "@otter/runtime/catalog/store";
import directory from "@otter/runtime/catalog/directory.json" with { type: "json" };
import { bindAccountEvents } from "@otter/runtime/account-copy";
import { type Platform } from "@otter/runtime/platform";
import { openTestHost } from "@otter/runtime/test-host";
import { listConnectionsTool } from "@otter/extension-agents/core/tools/connections";
import { runAgentTool, toolTitle } from "@otter/extension-agents/core/tools/index";
import { gate } from "@otter/runtime/testing";
import { startCore } from "../testing.ts";

const run = Effect.runPromise;
const owner = "copy-a";
const broadcast = vi.fn();
let database: DatabaseSync;
let close: (() => void) | undefined;

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  broadcast.mockClear();
});

afterEach(() => {
  close?.();
  close = undefined;
  database.close();
});

async function open(options: Partial<CatalogHost> = {}) {
  close?.();
  close = openTestHost({
    database: () => database,
    broadcast,
    log: vi.fn(),
  } as unknown as Platform);
  bindAccountEvents(owner);
  const api = await run(createCatalog({ platform: "web", ...options }));
  const list = () => run(api.operations.list({ owner }));
  async function change(change: CatalogChange) {
    return run(api.operations.change({ owner, revision: (await list()).revision, change }));
  }
  async function invoke(invocation: CatalogInvocation) {
    return run(api.operations.invoke({ owner, revision: (await list()).revision, invocation }));
  }
  const release = (await list()).entries[0]?.latest;
  return { ...api, list, change, invoke, release };
}

const id = "fieldwork.issues";
const reading = "studio.reading-list";
function installed(snapshot: CatalogSnapshot, extension = id) {
  return snapshot.entries.find((entry) => entry.id === extension)!.installed!;
}

async function setup(options: Partial<CatalogHost> = {}) {
  const app = await open(options);
  const { sha256, otter } = app.release!;
  await app.change({ op: "install", id, sha256, grants: otter.permissions });
  const result = await app.change({ op: "connect", id, name: "Work" });
  const [project] = installed(result).connections;
  const target = {
    id,
    connectionId: project.id,
    contributionId: "issues",
    surface: "module" as const,
  };
  const save = {
    ...target,
    contributionId: "save-issue",
    surface: "message" as const,
    action: "create" as const,
    selection: { accountId: "work", messageId: "abc", subject: "Planning\r\nmeeting" },
    confirmed: true as const,
  };
  return { ...app, target, save };
}

async function fixtureRelease(version: string, extra = false) {
  const original = (await verifyRelease(directory.releases[0])).otter;
  return packExtension({
    version,
    otter: {
      ...original,
      id: reading,
      name: "Reading List",
      permissions: extra ? original.permissions : ["storage.local"],
      contributes: extra
        ? original.contributes
        : {
            connectionProviders: original.contributes.connectionProviders,
            modules: original.contributes.modules,
          },
    },
  });
}

async function pin(releases: ExtensionRelease[], revoked: ExtensionRelease[] = []) {
  const json = JSON.stringify(
    await buildCatalog(
      releases,
      revoked.map(({ otter, version }) => ({ id: otter.id, version })),
    ),
  );
  return { json, sha256: await sha256(json) };
}

it("discards accounts on hosts with no catalog without adding extension tables", () => {
  close = openTestHost({
    database: () => database,
    broadcast,
    log: vi.fn(),
  } as unknown as Platform);
  Effect.runSync(clearCatalog);
  expect(
    database.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'extension_%'").all(),
  ).toEqual([]);
});

it("discovers without installing, verifies consent against a specific release and emits only owner metadata", async () => {
  const app = await open();
  const { sha256, otter } = app.release!;
  const exposed = (await app.list()).entries[0].latest!;
  Object.assign(exposed.otter, { name: "Changed in the caller" });
  expect((await app.list()).entries[0].latest).toEqual(app.release);
  expect(activeExtensions(await app.list())).toEqual([]);
  expect(Effect.runSync(catalogTools)).toEqual([]);
  for (const change of [
    { op: "install", id, sha256: "f".repeat(64), grants: otter.permissions },
    { op: "install", id, sha256, grants: ["agent.write"] },
    { op: "update", id, sha256, grants: otter.permissions },
    { op: "install", id, sha256, grants: ["storage.local"], script: "run" },
  ])
    await expect(app.change(change as CatalogChange)).rejects.toThrow();
  expect(broadcast).not.toHaveBeenCalled();
  const snapshot = await app.change({ op: "install", id, sha256, grants: [] });
  expect(snapshot.revision).toBe(1);
  expect(activeExtensions(snapshot)).toEqual([]);
  expect(broadcast).toHaveBeenCalledExactlyOnceWith("catalog:changed", { owner });
  await expect(app.change({ op: "connect", id, name: "Work" })).rejects.toThrow("storage");
  await expect(
    app.operations
      .change({ owner, revision: 0, change: { op: "uninstall", id } })
      .pipe(Effect.runPromise),
  ).rejects.toThrow("changed");
  expect(installed(await app.list()).grants).toEqual([]);
});

it("supports independent connections, commands and module actions across restart", async () => {
  const { target, change, invoke } = await setup();
  const withTwo = await change({ op: "connect", id, name: "Personal" });
  const other = { ...target, connectionId: installed(withTwo).connections[1].id };
  expect(Effect.runSync(catalogConnections()).map((row) => row.label)).toEqual([
    "Work",
    "Personal",
  ]);
  const {
    records: [issue],
  } = await invoke({
    ...target,
    surface: "command",
    contributionId: "new-issue",
    action: "create",
    title: "Budget review",
  });
  await invoke({ ...other, action: "create", title: "Flowers" });
  await expect(
    invoke({ ...other, action: "complete", recordId: issue.id, completed: true }),
  ).rejects.toThrow();
  await invoke({ ...target, action: "complete", recordId: issue.id, completed: true });
  await expect(
    invoke({
      ...target,
      surface: "command",
      contributionId: "search",
      action: "create",
      title: "Oops",
    }),
  ).rejects.toThrow();
  expect(
    (
      await invoke({
        ...target,
        surface: "command",
        contributionId: "search",
        action: "list",
        query: "BUDGET",
      })
    ).records,
  ).toEqual([{ ...issue, completed: true }]);
  const reopened = await open();
  expect(
    installed(await reopened.list()).connections.map((connection) => connection.count),
  ).toEqual([1, 1]);
  await reopened.change({ op: "disconnect", id, connectionId: target.connectionId });
  await expect(reopened.invoke({ ...target, action: "list" })).rejects.toThrow();
  expect(
    (await reopened.invoke({ ...other, action: "list" })).records.map((record) => record.title),
  ).toEqual(["Flowers"]);
  expect(database.prepare("SELECT count(*) n FROM extension_items").get()?.n).toBe(1);
  await reopened.change({ op: "uninstall", id });
  expect(database.prepare("SELECT count(*) n FROM extension_items").get()?.n).toBe(0);
  expect(installed(await reopened.list())).toBeNull();
});

it("searches only list commands across live connections, with bounded literal Unicode matches", async () => {
  const { target, change, invoke, operations, list } = await setup();
  const next = await change({ op: "connect", id, name: "Personal" });
  const other = installed(next).connections[1].id;
  for (let index = 0; index < 27; index++)
    await invoke({
      ...target,
      connectionId: index % 2 ? other : target.connectionId,
      action: "create",
      title: "REPÉRAGE 50% " + index,
    });
  const request = {
    owner,
    revision: (await list()).revision,
    id,
    contributionId: "search",
    query: "  repe\u0301rage ",
  };
  const search = (patch: Partial<typeof request> = {}) =>
    run(operations.search({ ...request, ...patch }));
  const hits = await search();
  expect(hits).toHaveLength(25);
  expect(hits.map((hit) => hit.record.title)).toEqual(
    Array.from({ length: 25 }, (_, i) => "REPÉRAGE 50% " + (26 - i)),
  );
  expect(hits[0].connectionId).toBe(target.connectionId);
  expect(hits[1].connectionId).toBe(other);
  expect(await search({ query: "%" })).toEqual(hits);
  expect(await search({ query: "_" })).toEqual([]);
  for (const patch of [
    { query: "  " },
    { query: "a".repeat(121) },
    { owner: "copy-b" },
    { revision: 0 },
    { id: reading },
    { contributionId: "new-issue" },
    { contributionId: "issues" },
  ])
    await expect(search(patch)).rejects.toThrow();
  const removed = await change({ op: "disconnect", id, connectionId: other });
  expect(await search({ revision: removed.revision })).toHaveLength(14);
  const revoked = await change({ op: "grants", id, grants: [] });
  await expect(search({ revision: revoked.revision })).rejects.toThrow("unavailable");
});

it("accepts only a confirmed selection and reads one subject from the host", async () => {
  const selectedSubject = vi.fn(() => Effect.succeed("Planning\r\nmeeting"));
  const { invoke, save, change, target } = await setup({ selectedSubject });
  for (const input of [
    { ...save, confirmed: false },
    { ...save, title: "Other message" },
    { ...save, contributionId: "unknown" },
    { ...save, selection: { ...save.selection, text: "email" } },
  ])
    await expect(invoke(input as CatalogInvocation)).rejects.toThrow();
  expect(selectedSubject).not.toHaveBeenCalled();
  expect((await invoke(save)).records[0].title).toBe("Planning meeting");
  expect(selectedSubject).toHaveBeenCalledExactlyOnceWith({ accountId: "work", messageId: "abc" });
  await change({ op: "grants", id, grants: ["storage.local"] });
  await expect(invoke(save)).rejects.toThrow();
  expect(selectedSubject).toHaveBeenCalledTimes(1);
  expect((await invoke({ ...target, action: "list" })).records).toHaveLength(1);
  expect(Effect.runSync(catalogTools)).toEqual([]);
});

it("rejects a subject that changed after the user confirmed, even when it renders identically", async () => {
  const { invoke, save, target } = await setup({
    selectedSubject: () => Effect.succeed("Planning meeting"),
  });
  await expect(invoke(save)).rejects.toThrow("subject changed");
  expect((await invoke({ ...target, action: "list" })).records).toHaveLength(0);
});

it.each(["revoke", "expire", "switch", "shutdown"])(
  "rejects delayed selections after %s",
  async (event) => {
    const started = gate();
    const release = gate();
    const { invoke, save, change } = await setup({
      selectedSubject: () =>
        Effect.promise(async () => {
          started.resolve();
          await release.promise;
          return "Planning\r\nmeeting";
        }),
    });
    const result = invoke(save);
    await started.promise;
    if (event === "revoke") await change({ op: "grants", id, grants: ["storage.local"] });
    if (event === "expire") {
      bindAccountEvents(owner, false);
      bindAccountEvents(owner);
    }
    if (event === "switch") bindAccountEvents("copy-b");
    if (event === "shutdown") await open();
    release.resolve();
    await expect(result).rejects.toThrow("changed");
    expect(database.prepare("SELECT count(*) n FROM extension_items").get()?.n).toBe(0);
  },
);

it("binds tools to the issuing account and requires approval with the exact destination", async () => {
  const { target, change, list } = await setup();
  const write = () => Effect.runSync(catalogTools).find((tool) => !tool.readOnly)!;
  const read = () => Effect.runSync(catalogTools).find((tool) => tool.readOnly)!;
  const args = { title: "Follow up", connectionId: target.connectionId };
  const decline = vi.fn(() => Effect.fail(new Error("Declined")));
  await expect(run(write().run(args, { confirm: decline }))).rejects.toThrow("Declined");
  expect(decline).toHaveBeenCalledExactlyOnceWith("Add “Follow up” to Work (fieldwork.issues)?");
  await expect(run(read().run(args, { confirm: decline }))).rejects.toThrow();
  await expect(
    run(write().run({ ...args, connectionId: "unknown" }, { confirm: decline })),
  ).rejects.toThrow();
  expect(decline).toHaveBeenCalledTimes(1);
  const confirm = vi.fn(() => Effect.void);
  const { records } = await run(write().run(args, { confirm }));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(
    (await run(read().run({ connectionId: target.connectionId }, { confirm }))).records,
  ).toEqual(records);
  expect(confirm).toHaveBeenCalledTimes(1);
  const stale = write();
  expect(toolTitle(stale.name)).toBe(stale.title);
  await change({ op: "grants", id, grants: ["storage.local", "agent.read"] });
  expect(toolTitle(stale.name)).toBeUndefined();
  expect(write()).toBeUndefined();
  await expect(run(stale.run(args, { confirm }))).rejects.toThrow("changed");
  const lookup = read();
  expect(toolTitle(lookup.name)).toBe(lookup.title);
  bindAccountEvents("copy-b");
  expect(toolTitle(lookup.name)).toBeUndefined();
  expect(Effect.runSync(catalogTools)).toEqual([]);
  await expect(run(lookup.run({ connectionId: target.connectionId }, { confirm }))).rejects.toThrow(
    "changed",
  );
  await expect(list()).rejects.toThrow("changed");
});

it("keeps the approval scope per connection and activation, with stable live tool references", async () => {
  const { target, change, invoke, release, list } = await setup();
  const write = () => Effect.runSync(catalogTools).find((tool) => !tool.readOnly)!;
  const scope = (connectionId = target.connectionId) => write().approval({ connectionId });
  const first = write();
  expect(write()).toBe(first);
  const original = scope();
  const activation = activeExtensions(await list())[0].activation;
  expect(original).toContain(activation);
  expect(original).toContain(id);
  expect(original).toContain(release!.version);
  expect(original).not.toContain("Work");
  await invoke({ ...target, action: "create", title: "Budget" });
  expect(write()).toBe(first);
  expect(scope()).toBe(original);
  const withTwo = await change({ op: "connect", id, name: "Personal" });
  expect(write()).not.toBe(first);
  await expect(
    run(
      first.run(
        { title: "Unknown destination", connectionId: installed(withTwo).connections[1].id },
        { confirm: () => Effect.void },
      ),
    ),
  ).rejects.toThrow();
  expect(scope(installed(withTwo).connections[1].id)).not.toBe(original);
  expect(scope()).toBe(original);
  expect(withTwo.entries[0].activation).toBe(activation);
  const next = await open();
  expect(scope()).toBe(original);
  await next.change({ op: "grants", id, grants: ["storage.local"] });
  await next.change({ op: "grants", id, grants: release!.otter.permissions });
  const regranted = scope();
  const granted = activeExtensions(await next.list())[0].activation;
  expect(granted).not.toBe(activation);
  expect(regranted).not.toBe(original);
  await next.change({ op: "enable", id, enabled: false });
  await next.change({ op: "enable", id, enabled: true });
  expect(scope()).not.toBe(regranted);
  expect(activeExtensions(await next.list())[0].activation).not.toBe(granted);
});

it("uses inventory IDs in agent tools and keeps queued requests alive across item changes", async () => {
  const { target, invoke } = await setup();
  const caller = { mode: () => "full-access" as const, turn: () => null };
  const inventory = await Effect.runPromise(runAgentTool(caller, "list_connections", {}));
  const [{ id: connectionId }] = JSON.parse(inventory.text);
  expect(connectionId).toBe(target.connectionId);
  const tool = Effect.runSync(catalogTools).find(({ readOnly }) => !readOnly)!;
  const titles = ["First", "Second"];
  const replies = await Promise.all(
    titles.map((title) =>
      Effect.runPromise(runAgentTool(caller, tool.name, { connectionId, title })),
    ),
  );
  expect(replies.every((reply) => !reply.isError)).toBe(true);
  const saved = await invoke({ ...target, action: "list" });
  expect(saved.records.map((record) => record.title).sort()).toEqual(titles);
});

it("rechecks an approved destination using the latest count after another edit", async () => {
  const { target, invoke, list } = await setup();
  const tool = Effect.runSync(catalogTools).find(({ readOnly }) => !readOnly)!;
  const confirmed = vi.fn(() =>
    Effect.promise(async () => {
      await invoke({ ...target, action: "create", title: "Typed by the user" });
    }),
  );
  const response = await run(
    tool.run({ title: "Approved", connectionId: target.connectionId }, { confirm: confirmed }),
  );
  const snapshot = await list();
  expect(confirmed).toHaveBeenCalledOnce();
  expect(response.revision).toBe(snapshot.revision);
  expect(installed(snapshot).connections[0].count).toBe(2);
  expect((await invoke({ ...target, action: "list" })).records).toHaveLength(2);
});

it("stops an approved write if the connection changes during approval", async () => {
  const { target, change } = await setup();
  const started = gate();
  const finish = gate();
  const write = Effect.runSync(catalogTools).find((tool) => !tool.readOnly)!;
  const submitted = run(
    write.run(
      { title: "Old", connectionId: target.connectionId },
      {
        confirm: () =>
          Effect.promise(async () => {
            started.resolve();
            await finish.promise;
          }),
      },
    ),
  );
  await started.promise;
  await change({ op: "disconnect", id, connectionId: target.connectionId });
  await change({ op: "connect", id, name: "Work" });
  finish.resolve();
  await expect(submitted).rejects.toThrow("changed");
  expect(database.prepare("SELECT count(*) n FROM extension_items").get()?.n).toBe(0);
});

it("retains same-user data through expiry, hides it on account switch and erases it on discard", async () => {
  const { invoke, target, operations, list } = await setup();
  await invoke({ ...target, action: "create", title: "Private" });
  bindAccountEvents(owner, false);
  await expect(list()).rejects.toThrow("changed");
  expect(Effect.runSync(catalogConnections())).toEqual([]);
  bindAccountEvents(owner);
  expect((await invoke({ ...target, action: "list" })).records[0].title).toBe("Private");
  bindAccountEvents("copy-b");
  expect(activeExtensions(await run(operations.list({ owner: "copy-b" })))).toEqual([]);
  expect(Effect.runSync(catalogConnections())).toEqual([]);
  Effect.runSync(clearCatalog);
  bindAccountEvents(owner);
  expect(activeExtensions(await list())).toEqual([]);
  expect(database.prepare("SELECT count(*) n FROM extension_items").get()?.n).toBe(0);
});

it("rolls back both a record and its revision when local storage rejects the commit", async () => {
  const { invoke, target, list } = await setup();
  const before = await list();
  database.exec(
    "CREATE TRIGGER reject_update BEFORE UPDATE ON extension_catalog BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
  );
  await expect(invoke({ ...target, action: "create", title: "One" })).rejects.toThrow("disk full");
  expect(await list()).toEqual(before);
  expect((await invoke({ ...target, action: "list" })).records).toEqual([]);
});

it("treats a private directory as additional, with a pinned digest and distinct publisher IDs", async () => {
  const privateRelease = await fixtureRelease("1.0.0");
  const privateCatalog = await pin([privateRelease]);
  const app = await open({ privateCatalog });
  const unrelated = await packExtension({
    version: privateRelease.version,
    otter: { ...privateRelease.otter, id: "fieldwork.another" },
  });
  expect((await app.list()).entries.map((item) => item.source)).toEqual(["directory", "private"]);
  const unavailable = await open({ privateCatalog: null });
  expect((await unavailable.list()).warning).toContain("could not be opened");
  for (const bad of [
    { ...privateCatalog, json: privateCatalog.json + "\n" },
    await pin([app.release!]),
    await pin([unrelated]),
  ]) {
    const broken = await open({ privateCatalog: bad });
    expect((await broken.list()).entries).toHaveLength(1);
    expect((await broken.list()).warning).toContain("could not be verified");
  }
  expect(
    (await (await open({ platform: "ios", privateCatalog, developerMode: true })).list()).entries,
  ).toEqual([]);
});

it("refreshes host-pinned catalogs, cancels pending approvals on withdrawal and preserves records", async () => {
  const app = await open();
  const version = await fixtureRelease("1.0.0", true);
  const feed = await pin([version]);
  await run(app.replacePrivateCatalog(feed));
  await app.change({
    op: "install",
    id: reading,
    sha256: version.sha256,
    grants: version.otter.permissions,
  });
  const connected = await app.change({ op: "connect", id: reading, name: "Books" });
  const connectionId = installed(connected, reading).connections[0].id;
  const target = {
    id: reading,
    connectionId,
    contributionId: "issues",
    surface: "module" as const,
  };
  const { records } = await app.invoke({ ...target, action: "create", title: "A book" });
  const write = Effect.runSync(catalogTools).find((tool) => !tool.readOnly)!;
  const originalScope = write.approval({ connectionId });
  const started = gate();
  const release = gate();
  const pending = run(
    write.run(
      { connectionId, title: "Another" },
      {
        confirm: () =>
          Effect.promise(async () => {
            started.resolve();
            await release.promise;
          }),
      },
    ),
  );
  await started.promise;
  const before = (await app.list()).revision;
  await run(app.replacePrivateCatalog(await pin([], [version])));
  expect((await app.list()).revision).toBe(before + 1);
  expect((await app.list()).entries[1].blocked).toContain("withdrew");
  expect(Effect.runSync(catalogTools)).toEqual([]);
  release.resolve();
  await expect(pending).rejects.toThrow("changed");
  await run(app.replacePrivateCatalog({ ...feed, sha256: "0".repeat(64) }));
  expect((await app.list()).warning).toContain("verified");
  expect(Effect.runSync(catalogTools)).toEqual([]);
  await run(app.replacePrivateCatalog(feed));
  expect((await app.invoke({ ...target, action: "list" })).records).toEqual(records);
  const current = Effect.runSync(catalogTools).find((tool) => !tool.readOnly)!;
  expect(current.approval({ connectionId })).not.toBe(originalScope);
  await run(app.replacePrivateCatalog());
  expect(Effect.runSync(catalogTools)).toEqual([]);
  expect((await app.list()).entries[1].blocked).toContain("original catalog");
  const next = await open();
  await expect(run(app.replacePrivateCatalog(feed))).rejects.toThrow("changed");
  expect((await run(Effect.result(app.replacePrivateCatalog(feed))))._tag).toBe("Failure");
  expect((await next.list()).entries[1].blocked).toContain("original catalog");
});

it("rejects a rewritten private version, ignores stale feeds and retains the old release on failed updates", async () => {
  const first = await fixtureRelease("1.0.0");
  const second = await fixtureRelease("2.0.0", true);
  const changed = await packExtension({
    version: first.version,
    otter: { ...first.otter, name: "Altered title" },
  });
  const app = await open({ privateCatalog: await pin([first]) });
  await app.change({
    op: "install",
    id: reading,
    sha256: first.sha256,
    grants: first.otter.permissions,
  });
  await app.change({ op: "connect", id: reading, name: "For later" });
  const replacement = await pin([changed]);
  await run(app.replacePrivateCatalog(replacement));
  expect(activeExtensions(await app.list())).toEqual([]);
  await expect(
    app.change({
      op: "update",
      id: reading,
      sha256: changed.sha256,
      grants: changed.otter.permissions,
    }),
  ).rejects.toThrow("changed");
  const valid = await pin([first, second]);
  const outcomes = await Promise.allSettled([
    run(app.replacePrivateCatalog(replacement)),
    run(app.replacePrivateCatalog(valid)),
  ]);
  expect(outcomes.map((item) => item.status)).toEqual(["rejected", "fulfilled"]);
  const before = await app.list();
  expect(activeExtensions(before)[0].manifest.name).toBe(first.otter.name);
  database.exec(
    "CREATE TRIGGER reject_update BEFORE UPDATE ON extension_catalog BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
  );
  await expect(
    app.change({
      op: "update",
      id: reading,
      sha256: second.sha256,
      grants: second.otter.permissions,
    }),
  ).rejects.toThrow("disk full");
  expect(await app.list()).toEqual(before);
  expect(Effect.runSync(catalogTools)).toEqual([]);
});

it("rejects a rewritten version after rollback and accepts the release originally reviewed", async () => {
  const v1 = await fixtureRelease("1.0.0");
  const v2 = await fixtureRelease("2.0.0", true);
  const rewritten = await packExtension({
    version: v2.version,
    otter: { ...v2.otter, name: "Rewritten" },
  });
  const host = await open({ privateCatalog: await pin([v1]) });
  const change = (op: "install" | "update" | "rollback", release: ExtensionRelease) =>
    host.change({ op, id: reading, sha256: release.sha256, grants: release.otter.permissions });
  await change("install", v1);
  await run(host.replacePrivateCatalog(await pin([v2])));
  const updated = await change("update", v2);
  expect(installed(updated, reading).previous).toBeNull();
  await run(host.replacePrivateCatalog(await pin([v1, v2])));
  await change("rollback", v1);
  await run(host.replacePrivateCatalog(await pin([v1, rewritten])));
  expect(canUpdate((await host.list()).entries[1])).toBe(false);
  await expect(change("update", rewritten)).rejects.toThrow("changed");
  expect(installed(await host.list(), reading).release).toEqual(v1);
  await run(host.replacePrivateCatalog(await pin([v1, v2])));
  expect(installed(await change("update", v2), reading).release).toEqual(v2);
});

it("adds and removes a workspace without replacing a command's connection or its items", async () => {
  const workspace = await fixtureRelease("2.0.0", true);
  const { connectionProviders, commands } = workspace.otter.contributes;
  const original = await packExtension({
    version: "1.0.0",
    otter: {
      ...workspace.otter,
      permissions: ["storage.local"],
      contributes: { connectionProviders, commands },
    },
  });
  const host = await open({ privateCatalog: await pin([original]) });
  const activate = (op: "install" | "update" | "rollback", { sha256 }: ExtensionRelease) =>
    host.change({ op, id: reading, sha256, grants: ["storage.local"] });
  await activate("install", original);
  const connected = await host.change({ op: "connect", id: reading, name: "Weekend" });
  const target = { id: reading, connectionId: installed(connected, reading).connections[0].id };
  const list = () =>
    host.invoke({ ...target, surface: "module", contributionId: "issues", action: "list" });
  const { records } = await host.invoke({
    ...target,
    surface: "command",
    contributionId: "new-issue",
    action: "create",
    title: "Invisible Cities",
  });
  await expect(list()).rejects.toThrow();
  await run(host.replacePrivateCatalog(await pin([original, workspace])));
  await activate("update", workspace);
  expect((await list()).records).toEqual(records);
  await activate("rollback", original);
  await expect(list()).rejects.toThrow();
  const result = await host.invoke({
    ...target,
    surface: "command",
    contributionId: "search",
    action: "list",
  });
  expect(result.records).toEqual(records);
});

it("requires explicit grants for new access, preserves data on upgrade and rollback, and blocks withdrawn versions", async () => {
  const v1 = await fixtureRelease("1.0.0");
  const v2 = await fixtureRelease("2.0.0", true);
  let host = await open({ privateCatalog: await pin([v1]) });
  await host.change({
    op: "install",
    id: reading,
    sha256: v1.sha256,
    grants: v1.otter.permissions,
  });
  const first = await host.change({ op: "connect", id: reading, name: "Unpublished" });
  const connectionId = installed(first, reading).connections[0].id;
  const target = {
    id: reading,
    connectionId,
    contributionId: "issues",
    surface: "module" as const,
  };
  const { records } = await host.invoke({ ...target, action: "create", title: "Book" });
  host = await open({ privateCatalog: await pin([v1, v2]) });
  expect(canUpdate((await host.list()).entries[1])).toBe(true);
  await expect(
    host.change({ op: "update", id: reading, sha256: v1.sha256, grants: v1.otter.permissions }),
  ).rejects.toThrow();
  const updated = await host.change({
    op: "update",
    id: reading,
    sha256: v2.sha256,
    grants: v1.otter.permissions,
  });
  expect(installed(updated, reading).release.version).toBe("2.0.0");
  expect(Effect.runSync(catalogTools)).toEqual([]);
  expect(activeExtensions(updated)[0].manifest.contributes.messageActions).toBeUndefined();
  await host.change({ op: "grants", id: reading, grants: v2.otter.permissions });
  expect(Effect.runSync(catalogTools)).toHaveLength(2);
  await host.change({ op: "enable", id: reading, enabled: false });
  expect(Effect.runSync(catalogTools)).toEqual([]);
  await expect(host.invoke({ ...target, action: "list" })).rejects.toThrow();
  await host.change({ op: "enable", id: reading, enabled: true });
  await host.change({
    op: "rollback",
    id: reading,
    sha256: v1.sha256,
    grants: v1.otter.permissions,
  });
  expect(Effect.runSync(catalogTools)).toEqual([]);
  expect(installed(await host.list(), reading).previous).toBeNull();
  expect((await host.invoke({ ...target, action: "list" })).records).toEqual(records);
  await host.change({ op: "update", id: reading, sha256: v2.sha256, grants: v2.otter.permissions });
  host = await open({ privateCatalog: await pin([v1], [v2]) });
  expect((await host.list()).entries[1].blocked).toContain("withdrew");
  expect(Effect.runSync(catalogTools)).toEqual([]);
  await expect(host.invoke({ ...target, action: "list" })).rejects.toThrow();
  await host.change({
    op: "rollback",
    id: reading,
    sha256: v1.sha256,
    grants: v1.otter.permissions,
  });
  expect((await host.invoke({ ...target, action: "list" })).records).toEqual(records);
});

it.each([EXTENSION_API_VERSION - 1, EXTENSION_API_VERSION + 1])(
  "explains API %i on an import and a pinned catalog without echoing file content",
  async (apiVersion) => {
    const { otter, version } = await fixtureRelease("1.0.0");
    const payload = { version, otter: { ...otter, apiVersion } };
    const release = { ...payload, sha256: await sha256(JSON.stringify(payload)) };
    const json = JSON.stringify({ apiVersion, releases: [release], revoked: [] });
    const app = await open({
      developerMode: true,
      privateCatalog: { json, sha256: await sha256(json) },
    });
    const expected = `Expected Otter extension API ${EXTENSION_API_VERSION}, received ${apiVersion}. Rebuild`;
    const before = await app.list();
    expect(before.warning).toContain(expected);
    await expect(
      run(app.operations.inspect({ owner, json: JSON.stringify(release) })),
    ).rejects.toThrow(expected);
    const bad = JSON.stringify({ ...release, otter: { ...otter, apiVersion: "private content" } });
    await expect(run(app.operations.inspect({ owner, json: bad }))).rejects.toThrow(
      `Expected Otter extension API ${EXTENSION_API_VERSION} as a number. Rebuild`,
    );
    expect(await app.list()).toEqual(before);
  },
);

it("imports only confirmed development releases, preserves trust source and refuses replacements", async () => {
  const first = await fixtureRelease("1.0.0");
  const second = await fixtureRelease("2.0.0", true);
  const json = JSON.stringify(first);
  let app = await open();
  await expect(run(app.operations.inspect({ owner, json }))).rejects.toThrow("disabled");
  app = await open({ developerMode: true });
  expect(await run(app.operations.inspect({ owner, json }))).toEqual(first);
  for (const invalid of [
    "{",
    JSON.stringify(app.release),
    JSON.stringify({ ...first, main: "run" }),
    JSON.stringify({ ...first, version: "2.0.0" }),
  ])
    await expect(run(app.operations.inspect({ owner, json: invalid }))).rejects.toThrow();
  await expect(
    app.change({ op: "import", json, sha256: second.sha256, grants: [] }),
  ).rejects.toThrow("changed");
  const imported = await app.change({
    op: "import",
    json,
    sha256: first.sha256,
    grants: first.otter.permissions,
  });
  expect(imported.entries[1].source).toBe("developer");
  await expect(
    app.change({ op: "import", json, sha256: first.sha256, grants: [] }),
  ).rejects.toThrow("newer");
  await app.change({
    op: "import",
    json: JSON.stringify(second),
    sha256: second.sha256,
    grants: second.otter.permissions,
  });
  const restored = await app.change({
    op: "rollback",
    id: reading,
    sha256: first.sha256,
    grants: first.otter.permissions,
  });
  expect(installed(restored, reading).release).toEqual(first);
  app = await open();
  expect(activeExtensions(await app.list())).toEqual([]);
  app = await open({ developerMode: true, privateCatalog: await pin([first]) });
  const collision = (await app.list()).entries.find((entry) => entry.id === reading)!;
  expect(collision.source).toBe("developer");
  expect(collision.blocked).toContain("reserved");
});

it("checks development files again on startup and isolates a damaged copy from trusted extensions", async () => {
  const app = await setup({ developerMode: true });
  const file = await fixtureRelease("1.0.0", true);
  await app.change({
    op: "import",
    json: JSON.stringify(file),
    sha256: file.sha256,
    grants: file.otter.permissions,
  });
  await app.change({ op: "connect", id: reading, name: "For later" });
  expect(Effect.runSync(catalogTools)).toHaveLength(4);
  database
    .prepare("UPDATE extension_catalog SET installs=replace(installs, ?, ?) WHERE owner=?")
    .run("Reading List", "Other title", owner);
  const reopened = await open({ developerMode: true });
  const snapshot = await reopened.list();
  expect(snapshot.entries.find((entry) => entry.id === reading)?.blocked).toContain("digest");
  expect(activeExtensions(snapshot).map((active) => active.manifest.id)).toEqual([id]);
  expect(Effect.runSync(catalogTools)).toHaveLength(2);
  await reopened.change({ op: "uninstall", id: reading });
  await reopened.change({
    op: "import",
    json: JSON.stringify(file),
    sha256: file.sha256,
    grants: file.otter.permissions,
  });
  expect(activeExtensions(await reopened.list())).toHaveLength(2);
});

it("isolates an unreadable index key and preserves it until an explicit removal", async () => {
  const { list, change, target, invoke } = await setup();
  database
    .prepare("UPDATE extension_catalog SET installs=json_set(installs, ?, 0) WHERE owner=?")
    .run('$."bad key"', owner);
  await invoke({ ...target, action: "create", title: "Kept" });
  const current = await list();
  expect(current.unavailable).toEqual([{ id: "unreadable-1", count: 0 }]);
  expect(JSON.stringify(current)).not.toContain("bad key");
  expect(activeExtensions(current)).toHaveLength(1);
  const cleaned = await change({ op: "uninstall", id: current.unavailable![0].id });
  expect(cleaned.unavailable).toBeUndefined();
  expect((await invoke({ ...target, action: "list" })).records[0].title).toBe("Kept");
});

it("isolates rejected installations without exposing their grants or discarding their items", async () => {
  const app = await setup({ developerMode: true });
  const file = await fixtureRelease("1.0.0", true);
  const add = {
    op: "import" as const,
    json: JSON.stringify(file),
    sha256: file.sha256,
    grants: file.otter.permissions,
  };
  await app.change(add);
  const connected = await app.change({ op: "connect", id: reading, name: "Books" });
  const target = {
    ...app.target,
    id: reading,
    connectionId: installed(connected, reading).connections[0].id,
  };
  await app.invoke({ ...target, action: "create", title: "Keep until removal" });
  database
    .prepare("UPDATE extension_catalog SET installs=json_set(installs, ?, 0) WHERE owner=?")
    .run(`$."${reading}".release.otter.apiVersion`, owner);
  const next = await open({ developerMode: true });
  const snapshot = await next.list();
  expect(snapshot.unavailable).toEqual([{ id: reading, count: 1 }]);
  expect(snapshot.entries.map((entry) => entry.id)).toEqual([id]);
  expect(Effect.runSync(catalogTools)).toHaveLength(2);
  await expect(next.invoke({ ...target, action: "list" })).rejects.toThrow();
  await expect(next.change(add)).rejects.toThrow("unavailable installation");
  await next.invoke({ ...app.target, action: "create", title: "Still active" });
  expect((await next.list()).unavailable).toEqual(snapshot.unavailable);
  await next.change({ op: "uninstall", id: reading });
  expect((await next.list()).unavailable).toBeUndefined();
  expect(database.prepare("SELECT extension FROM extension_items").all()).toEqual([
    { extension: id },
  ]);
  expect(installed(await next.change(add), reading).connections).toEqual([]);
});

it("rejects an obsolete rollback candidate without disabling the current installation", async () => {
  const app = await setup();
  database
    .prepare(
      "UPDATE extension_catalog SET installs=json_set(installs, ?, json_set(json_extract(installs, ?), '$.otter.apiVersion', 0)) WHERE owner=?",
    )
    .run(`$."${id}".previous`, `$."${id}".release`, owner);
  const next = await open();
  const snapshot = await next.list();
  expect(installed(snapshot).previous).toBeNull();
  expect(activeExtensions(snapshot).map((entry) => entry.manifest.id)).toEqual([id]);
  await expect(
    next.change({ op: "rollback", id, sha256: app.release!.sha256, grants: [] }),
  ).rejects.toThrow("changed");
});

it("registers the pinned catalog in the desktop backend and shares its connection inventory", async () => {
  const release = await fixtureRelease("1.0.0");
  const host = {
    database: () => database,
    kind: "desktop",
    privateCatalog: async () => pin([release]),
    google: { load: () => Effect.void },
    relaySession: "bearer",
    files: { read: async () => null, write: async () => {}, list: async () => [] },
    secrets: { get: async () => null },
    log: vi.fn(),
    broadcast,
    onResume: () => () => {},
  } as unknown as Platform;
  const core = await startCore(host, [], { modules: [] });
  try {
    expect(core.channels()).toEqual(
      expect.arrayContaining([
        "catalog:list",
        "catalog:inspect",
        "catalog:change",
        "catalog:invoke",
        "catalog:search",
      ]),
    );
    await expect(core.invoke("catalog:list", { owner })).rejects.toThrow("changed");
    bindAccountEvents(owner);
    const snapshot = (await core.invoke("catalog:list", { owner })) as CatalogSnapshot;
    expect(snapshot.developerMode).toBe(false);
    expect(
      snapshot.entries.some((entry) => entry.source === "private" && entry.id === reading),
    ).toBe(true);
    const change = async (revision: number, change: CatalogChange) =>
      (await core.invoke("catalog:change", { owner, revision, change })) as CatalogSnapshot;
    const add = await change(snapshot.revision, {
      op: "install",
      id: reading,
      sha256: release.sha256,
      grants: ["storage.local"],
    });
    const connected = await change(add.revision, { op: "connect", id: reading, name: "For later" });
    const connection = installed(connected, reading).connections[0];
    const connections = () => core.invoke("connections:list", { owner });
    expect(await connections()).toContainEqual(
      expect.objectContaining({
        source: "catalog",
        id: reading + ":" + connection.id,
        title: "Reading List",
        label: "For later",
      }),
    );
    await change(connected.revision, { op: "enable", id: reading, enabled: false });
    expect(await connections()).toEqual([]);
  } finally {
    await core.shutdown();
  }
});

it("shares project names with an agent only while at least one of its tools is granted", async () => {
  const { change } = await setup();
  const agent = () =>
    run(
      listConnectionsTool.run(
        {},
        {
          caller: { mode: () => "full-access", turn: () => null },
          confirm: () => Effect.die("unexpected approval"),
        },
      ),
    );
  expect(await agent()).toMatchObject([{ provider: id, label: "Work" }]);
  await change({ op: "grants", id, grants: ["storage.local", "mail.readSelectedSubject"] });
  expect(Effect.runSync(catalogConnections())).toMatchObject([{ provider: id, label: "Work" }]);
  expect(await agent()).toEqual([]);
  await change({ op: "grants", id, grants: ["storage.local", "agent.write"] });
  expect(await agent()).toMatchObject([{ provider: id, label: "Work" }]);
  expect(Effect.runSync(catalogTools).some((item) => item.readOnly)).toBe(false);
  await change({ op: "enable", id, enabled: false });
  expect(await agent()).toEqual([]);
});
