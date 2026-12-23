import { runAgentTool } from "@otter/extension-agents/core/tools/index";
import * as calendars from "@otter/extension-calendar/core/calendar-store";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getKv, setKv } from "@otter/runtime/connections/state";
import type { ConnectionInstance, ConnectionProvider } from "@otter/runtime/connections/registry";
import { bindAccountEvents } from "@otter/runtime/account-copy";
import { gate } from "@otter/runtime/testing";

import { boot, personal, work } from "./connection-host.ts";
afterEach(() => vi.unstubAllGlobals());

async function agentInventory() {
  const response = await Effect.runPromise(
    runAgentTool({ turn: () => null, mode: () => "full-access" }, "list_connections", {}),
  );
  expect(response.isError).toBe(false);
  return JSON.parse(response.text);
}

describe("connection ownership", () => {
  it("syncs Calendar without Mail and retires only the changed Google or Microsoft connection", async () => {
    const { backend, db, network, platform, google, microsoft, grants, auth, list } = await boot([
      personal,
      work,
    ]);
    expect(backend.channels()).toContain("calendar:sync");
    expect(backend.channels().some((key) => key.startsWith("gmail:"))).toBe(false);
    expect(platform.google.load).toHaveBeenCalledOnce();
    expect(platform.microsoft?.load).toHaveBeenCalledOnce();
    expect(await backend.invoke("connections:accounts")).toMatchObject([
      { id: personal.id, capabilities: { calendar: true } },
      { id: work.id, capabilities: { calendar: false } },
    ]);
    const rows = await list();
    expect(rows).toMatchObject([
      {
        provider: "google",
        id: personal.id,
        signedIn: true,
        resources: [
          { kind: "mail", granted: false, enabled: false },
          { kind: "calendar", granted: true, enabled: true },
        ],
      },
      {
        provider: "microsoft",
        id: work.id,
        signedIn: true,
        resources: [
          { kind: "mail", granted: true, enabled: false },
          { kind: "calendar", granted: false, enabled: false },
        ],
      },
    ]);
    expect(await agentInventory()).toEqual(rows);
    await backend.invoke("calendar:sync");
    await vi.waitFor(() =>
      expect(Effect.runSync(calendars.getEvent(personal.id, "primary", "event"))).toBeTruthy(),
    );
    expect(network.some((path) => path.endsWith("/me/calendars"))).toBe(false);

    const outlook = { provider: "microsoft", id: work.id, owner: null };
    const googleRef = { provider: "google", id: personal.id, owner: null };
    await expect(
      backend.invoke("connections:disconnect", { ...googleRef, provider: "microsoft" }),
    ).rejects.toThrow("no longer exists");
    await expect(
      backend.invoke("connections:reauthorize", { ...outlook, services: ["calendar"] }),
    ).resolves.toMatchObject({
      id: work.id,
      resources: [
        { granted: true, enabled: false },
        { granted: true, enabled: true },
      ],
    });
    expect(microsoft).toHaveBeenCalledExactlyOnceWith(
      work.email,
      undefined,
      expect.any(Number),
      undefined,
    );
    await vi.waitFor(() =>
      expect(network.some((path) => path.endsWith("/calendarView/delta"))).toBe(true),
    );
    grants.set(personal.id, []);
    await expect(backend.invoke("connections:reauthorize", googleRef)).resolves.toMatchObject({
      id: personal.id,
      resources: [{ granted: false }, { granted: false }],
    });
    expect(google).toHaveBeenCalledExactlyOnceWith(
      personal.email,
      ["calendar"],
      expect.any(Number),
    );
    expect(Effect.runSync(calendars.getEvent(personal.id, "primary", "event"))).toBeNull();
    await expect(backend.invoke("connections:check", outlook)).resolves.toMatchObject({
      id: work.id,
      resources: [{ granted: true }, { granted: true }],
    });
    const source = "invite-added:" + personal.id + ":event";
    const destination = "invite-added:" + work.id + ":event";
    Effect.runSync(setKv(source, JSON.stringify({ accountId: work.id })));
    Effect.runSync(setKv(destination, JSON.stringify({ accountId: personal.id })));
    await backend.invoke("connections:disconnect", googleRef);
    expect(Effect.runSync(getKv(source))).toBeNull();
    expect(Effect.runSync(getKv(destination))).toBeNull();
    await expect(
      backend.invoke("calendar:listCalendars", { accountIds: [personal.id] }),
    ).resolves.toEqual([]);
    expect(auth.removeTokens).toHaveBeenCalledExactlyOnceWith(personal.id);
    expect((await list()).map((row) => row.id)).toEqual([work.id]);
    expect(await agentInventory()).toEqual(await list());
    expect(network.some((path) => /gmail|messages|mailFolders/.test(path))).toBe(false);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name='messages'").get(),
    ).toBeUndefined();
  });

  it("offers only active resources and available providers, with owner-bound cancellation", async () => {
    const { backend, platform, auth } = await boot([personal]);
    const options = () => backend.invoke("connections:providers");
    expect(await options()).toMatchObject([
      { id: "google", resources: ["calendar"], actions: ["connect", "reauthorize", "disconnect"] },
      {
        id: "microsoft",
        resources: ["calendar"],
        actions: ["connect", "reauthorize", "disconnect"],
      },
    ]);
    await expect(
      backend.invoke("connections:connect", {
        provider: "google",
        owner: null,
        services: ["mail"],
      }),
    ).rejects.toThrow("available on this device");
    platform.microsoft!.available = () => Effect.succeed(false);
    expect(await options()).toMatchObject([
      { id: "google", resources: ["calendar"] },
      { id: "microsoft", actions: ["disconnect"] },
    ]);
    await expect(backend.invoke("connections:cancelSignIn", { owner: "old" })).rejects.toThrow();
    expect(auth.cancelSignIn).not.toHaveBeenCalled();
    await backend.invoke("connections:cancelSignIn", { owner: null });
    expect(auth.cancelSignIn).toHaveBeenCalledTimes(2);
  });

  it("honors resource and package switches before the first read, separately from the rail", async () => {
    const { list, backend, network } = await boot([personal], [], {
      "calendar:off": JSON.stringify([personal.id]),
    });
    const visible = async () =>
      (await list())[0]?.resources.find((resource) => resource.kind === "calendar")?.enabled;
    const setUi = (key: string, value: unknown) =>
      backend.invoke("preferences:setUi", { key, value: JSON.stringify(value) });
    expect(await visible()).toBe(false);
    await backend.invoke("calendar:sync");
    expect(await backend.invoke("calendar:listCalendars", { accountIds: [personal.id] })).toEqual(
      [],
    );
    expect(network).toEqual([]);

    await setUi("otter:modules", { "extension:calendar": false });
    await setUi("calendar:off", []);
    expect(await backend.invoke("connections:providers")).toMatchObject([
      { id: "google", resources: [], actions: ["disconnect"] },
      { id: "microsoft", resources: [], actions: ["disconnect"] },
    ]);
    expect(await visible()).toBe(false);
    expect(network).toEqual([]);

    await setUi("otter:modules", { calendar: false });
    expect(await visible()).toBe(true);
    await backend.invoke("calendar:sync");
    await vi.waitFor(() =>
      expect(Effect.runSync(calendars.getEvent(personal.id, "primary", "event"))).toBeTruthy(),
    );
    await setUi("calendar:off", [personal.id]);
    expect(await visible()).toBe(false);
    expect(Effect.runSync(calendars.getEvent(personal.id, "primary", "event"))).toBeNull();
  });

  it("routes per-instance actions, exposing only declared resources in both inventories", async () => {
    const connections = new Map<string, ConnectionInstance>();
    function save(id: string, granted: boolean) {
      const row = {
        id,
        label: id,
        signedIn: granted,
        token: "never public",
        resources: [
          { kind: "tasks", enabled: granted, granted, needs: [], secret: "never public" },
        ],
      };
      connections.set(id, row);
      return row;
    }
    const tasks: ConnectionProvider = {
      id: "tasks",
      title: "Tasks",
      resources: ["tasks"],
      list: () => Effect.succeed([...connections.values()]),
      connect: () => Effect.sync(() => save("workspace-" + connections.size, true)),
      reauthorize: (id) => Effect.sync(() => save(id, true)),
      disconnect: (id) =>
        Effect.sync(() => {
          connections.delete(id);
        }),
    };
    const { backend, list } = await boot(
      [],
      [
        tasks,
        {
          id: "broken",
          title: "Broken",
          resources: [],
          list: () => {
            throw new Error("Unavailable");
          },
        },
      ],
    );
    const options = { provider: "tasks", owner: null };
    const first = { ...options, id: "tasks:workspace-0" };
    const second = { ...options, id: "tasks:workspace-1" };
    expect(await backend.invoke("connections:providers")).toContainEqual(
      expect.objectContaining({ id: "tasks", actions: ["connect", "reauthorize", "disconnect"] }),
    );
    await backend.invoke("connections:connect", options);
    await backend.invoke("connections:connect", options);
    save("workspace-0", false);
    const inventory = await list();
    expect(inventory).toMatchObject([
      { id: first.id, signedIn: false },
      { id: second.id, signedIn: true },
    ]);
    expect(JSON.stringify(inventory)).not.toContain("never public");
    expect(await agentInventory()).toEqual(inventory);
    await expect(
      backend.invoke("connections:disconnect", { ...second, owner: "other" }),
    ).rejects.toThrow("Otter account changed");
    await expect(
      backend.invoke("connections:disconnect", { ...second, id: "other:workspace-1" }),
    ).rejects.toThrow("Choose a connection");
    await expect(backend.invoke("connections:reauthorize", first)).resolves.toMatchObject({
      id: first.id,
      signedIn: true,
    });
    await backend.invoke("connections:disconnect", second);
    await expect(backend.invoke("connections:check", second)).resolves.toBeNull();
    expect(await list()).toMatchObject([{ id: first.id, signedIn: true }]);
  });

  it("checks all results again after a slower provider finishes", async () => {
    const started = gate();
    const finish = gate();
    const { backend, list } = await boot(
      [personal],
      [
        {
          id: "board",
          title: "Board",
          resources: [],
          list: () =>
            Effect.succeed([{ id: "first", label: "Board", signedIn: true, resources: [] }]),
        },
        {
          id: "slow",
          title: "Slow",
          resources: [],
          list: () =>
            Effect.promise(async () => {
              started.resolve();
              await finish.promise;
              return [];
            }),
        },
      ],
    );
    const result = list();
    await started.promise;
    const set = (key: string, value: unknown) =>
      backend.invoke("preferences:setUi", { key, value: JSON.stringify(value) });
    await set("otter:modules", { "extension:board": false });
    await set("calendar:off", [personal.id]);
    await set("otter:modules", {});
    finish.resolve();
    const rows = await result;
    expect(rows.map((row) => row.provider)).toEqual(["google"]);
    expect(rows[0]?.resources[1]).toMatchObject({ kind: "calendar", enabled: false });
    expect((await list()).map((row) => row.provider)).toContain("board");
  });

  it("omits a provider disabled while checking the platform", async () => {
    const started = gate();
    const finish = gate();
    const { backend, platform } = await boot(
      [personal],
      [{ id: "board", title: "Board", resources: [], list: () => Effect.succeed([]) }],
    );
    platform.microsoft!.available = () =>
      Effect.promise(async () => {
        started.resolve();
        await finish.promise;
        return true;
      });
    const pending = backend.invoke("connections:providers");
    await started.promise;
    await backend.invoke("preferences:setUi", {
      key: "otter:modules",
      value: JSON.stringify({ "extension:board": false }),
    });
    finish.resolve();
    expect(await pending).not.toContainEqual(expect.objectContaining({ id: "board" }));
  });

  it("drops an inventory response when the account changes", async () => {
    const started = gate(),
      finish = gate();
    const { list } = await boot(
      [],
      [
        {
          id: "slow",
          title: "Slow",
          resources: [],
          list: () =>
            Effect.promise(async () => {
              started.resolve();
              await finish.promise;
              return [];
            }),
        },
      ],
    );
    const pending = list();
    await started.promise;
    bindAccountEvents("another");
    finish.resolve();
    await expect(pending).rejects.toThrow("Otter account changed");
  });
});
