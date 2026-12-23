import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@otter/runtime/logger", () => ({
  logger: { error: vi.fn(), failure: vi.fn(), info: vi.fn() },
}));

import {
  activateExtensions as install,
  registeredAgents,
  type CoreExtension,
} from "@otter/runtime/extensions";
import mail from "@otter/extension-mail/core";
import { gate } from "@otter/runtime/testing";
import { registeredConnections, connectionProviders } from "@otter/runtime/connections/registry";
import { operationRegistry } from "@otter/runtime/operations";
import { followUiPreferences } from "@otter/runtime/modules";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { contributedTools, registerAgentTools } from "@otter/runtime/tools";
import { agentTools, type AgentTool } from "@otter/extension-agents/core/tools/index";
import type { AgentType } from "@otter/contracts/agent-provider";

let registry: ReturnType<typeof operationRegistry>;
let scope: Scope.Closeable;
const activateExtensions = (list: CoreExtension[]) =>
  Effect.runPromise(Scope.provide(install(registry, list), scope));
beforeEach(() => {
  followUiPreferences({});
  registry = operationRegistry();
  scope = Scope.makeUnsafe();
});
afterEach(() => Effect.runPromise(Scope.close(scope, Exit.void)));

const manifest = (id: string, tools: string[] = [], agent = false) => ({
  id,
  name: id,
  description: id,
  apiVersion: 1 as const,
  contributes: {
    tools: tools.map((name) => ({ id: name, title: name })),
    agentTypes: agent ? [{ id, title: id }] : [],
  },
  dataUse: "",
});

describe("activating extensions", () => {
  it("drops what an extension registered when it fails, and keeps the others", async () => {
    await activateExtensions([
      {
        manifest: manifest("broken", [], true),
        operations: { "broken:one": () => Effect.succeed(1) },
        activate({ registerAgent }) {
          registerAgent({ kind: "broken" } as AgentType);
          throw new Error("boom");
        },
      },
      {
        manifest: manifest("fine"),
        operations: { "fine:one": () => Effect.succeed(1) },
      },
    ]);
    expect(registry.channels().includes("broken:one")).toBe(false);
    expect(registeredAgents().has("broken")).toBe(false);
    expect(registry.channels().includes("fine:one")).toBe(true);
  });

  it("refuses a channel another part of the app serves", async () => {
    registry.contribute("taken:channel", () => Effect.succeed("core's"));
    await activateExtensions([
      {
        manifest: manifest("greedy"),
        operations: { "taken:channel": () => Effect.succeed("greedy's") },
      },
    ]);
    expect(await Effect.runPromise(registry.request("taken:channel"))).toBe("core's");
  });

  it("commits in manifest order and disposes subscriptions on failure and shutdown", async () => {
    const freed: string[] = [];
    await activateExtensions(
      ["first", "second"].map((id) => ({
        manifest: manifest(id),
        operations: { "shared:request": () => Effect.succeed(id) },
        activate: () =>
          Effect.gen(function* () {
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                freed.push(id);
              }),
            );
            if (id === "first") yield* Effect.yieldNow;
          }),
      })),
    );
    expect(freed).toEqual(["second"]);
    expect(await Effect.runPromise(registry.request("shared:request"))).toBe("first");
    await Effect.runPromise(Scope.close(scope, Exit.void));
    expect(freed).toEqual(["second", "first"]);
    expect(registry.channels()).toEqual([]);
  });

  it("gives every agent an extension's tools, once, and none of one that failed", async () => {
    const tool = (name: string): AgentTool => ({
      name,
      title: name,
      description: name,
      input: { type: "object", properties: {} },
      readOnly: true,
      run: () => Effect.succeed(name),
    });
    await activateExtensions([
      mail,
      {
        manifest: manifest("ledger", ["read_ledger"]),
        activate({ registerTools }) {
          registerTools([tool("read_ledger")]);
        },
      },
      {
        manifest: manifest("copycat", ["its_own", "read_ledger"]),
        activate({ registerTools }) {
          registerTools([tool("its_own")]);
          registerTools([tool("read_ledger")]);
        },
      },
      {
        manifest: manifest("mail-thief", ["search_mail"]),
        activate({ registerTools }) {
          registerTools([tool("search_mail")]);
        },
      },
    ]);
    const names = Effect.runSync(agentTools({ mode: () => "full-access", turn: () => null })).map(
      (t) => t.name,
    );
    expect(names.filter((n) => n === "read_ledger")).toHaveLength(1);
    expect(names.filter((n) => n === "search_mail")).toHaveLength(1);
    expect(names).not.toContain("its_own");
  });

  it("gives an extension's tools only while the user has it on: its Lab, then its module", async () => {
    const host = { releaseTrack: "dev" } as Platform;
    setTestHost(host);
    const tools = () =>
      Effect.runSync(agentTools({ mode: () => "full-access", turn: () => null })).map(
        (t) => t.name,
      );
    await activateExtensions([
      {
        manifest: {
          ...manifest("books"),
          lab: "modules:accounting",
          contributes: {
            modules: [{ id: "books", title: "Books", home: "home" }],
            tools: [{ id: "read_books", title: "Read books" }],
          },
        },
        activate({ registerTools }) {
          registerTools([
            {
              name: "read_books",
              title: "Read books",
              description: "Reads the books.",
              input: { type: "object", properties: {} },
              readOnly: true,
              run: () => Effect.succeed(null),
            },
          ]);
        },
      },
    ]);
    expect(tools()).not.toContain("read_books");
    followUiPreferences({ "otter:labs": JSON.stringify({ "modules:accounting": true }) });
    expect(tools()).toContain("read_books");
    followUiPreferences({
      "otter:labs": JSON.stringify({ "modules:accounting": true }),
      "otter:modules": JSON.stringify({ "extension:books": false }),
    });
    expect(tools()).not.toContain("read_books");
    host.releaseTrack = "stable";
    followUiPreferences({ "otter:labs": JSON.stringify({ "modules:accounting": true }) });
    expect(tools()).not.toContain("read_books");
  });
});

it("continues activation and shutdown when an extension's cleanup throws", async () => {
  const finished = vi.fn();
  const badCleanup = () => Effect.addFinalizer(() => Effect.die(new Error("Broken cleanup")));
  await activateExtensions([
    {
      manifest: manifest("cannot-start"),
      activate: () => Effect.andThen(badCleanup(), Effect.fail(new Error("Startup failed"))),
    },
    { manifest: manifest("cannot-stop"), activate: badCleanup },
    {
      manifest: manifest("healthy"),
      operations: { "healthy:run": () => Effect.succeed("ok") },
      activate: () =>
        Effect.addFinalizer(() =>
          Effect.sync(() => {
            finished();
          }),
        ),
    },
  ]);
  expect(await Effect.runPromise(registry.request("healthy:run"))).toBe("ok");
  await Effect.runPromise(Scope.close(scope, Exit.void));
  expect(finished).toHaveBeenCalledOnce();
  expect(registry.channels()).toEqual([]);
});

it("ties registrations and their disposers to the host that activated them", async () => {
  setTestHost({ releaseTrack: "dev" } as Platform);
  const tool = { name: "fixture" } as AgentTool;
  const extension = {
    manifest: manifest("fixture", ["fixture"], true),
    activate({ registerAgent, registerTools }) {
      registerAgent({ kind: "fixture" } as AgentType);
      registerTools([tool]);
    },
  } satisfies CoreExtension;
  await activateExtensions([extension]);
  const first = scope;
  expect(registeredAgents().has("fixture")).toBe(true);
  expect(Effect.runSync(contributedTools)).toEqual([tool]);
  setTestHost({ releaseTrack: "dev" } as Platform);
  expect(registeredAgents().size).toBe(0);
  expect(Effect.runSync(contributedTools)).toEqual([]);
  scope = Scope.makeUnsafe();
  await activateExtensions([extension]);
  await Effect.runPromise(Scope.close(first, Exit.void));
  const drop = registerAgentTools([{ ...tool, name: "temporary" }], () => true);
  drop();
  drop();
  expect(registeredAgents().has("fixture")).toBe(true);
  expect(Effect.runSync(contributedTools)).toEqual([tool]);
});

it("rejects undeclared, duplicate and absent registrations as a unit", async () => {
  const extra = { name: "extra" } as AgentTool;
  const good = { name: "reviewed" } as AgentTool;
  await activateExtensions([
    {
      manifest: manifest("undeclared", ["reviewed"]),
      operations: { "rogue:start": () => Effect.void },
      activate({ registerTools }) {
        registerTools([good, extra]);
      },
    },
    {
      manifest: manifest("twice", ["reviewed"]),
      activate({ registerTools }) {
        registerTools([good, good]);
      },
    },
    {
      manifest: manifest("missing", ["reviewed"], true),
      activate({ registerAgent }) {
        registerAgent({ kind: "missing" } as AgentType);
      },
    },
    {
      manifest: manifest("honest", ["reviewed"]),
      activate({ registerTools }) {
        registerTools([good]);
      },
    },
  ]);
  expect(registry.channels()).not.toContain("rogue:start");
  expect(registeredAgents().has("missing")).toBe(false);
  expect(Effect.runSync(contributedTools)).toEqual([good]);
});

it("allows a package to provide an agent, connections, tools and independently scoped operations", async () => {
  const mixed = manifest("mixed", ["inspect"], true);
  await activateExtensions([
    {
      manifest: {
        ...mixed,
        contributes: {
          ...mixed.contributes,
          connectionProviders: [{ id: "remote", title: "Remote" }],
        },
      },
      operations: { "mixed:local": () => Effect.succeed("local") },
      accountOperations: { "mixed:remote": () => Effect.succeed("remote") },
      activate({ registerAgent, registerConnectionProvider, registerTools }) {
        registerAgent({ kind: "mixed" } as AgentType);
        registerTools([{ name: "inspect" } as AgentTool]);
        registerConnectionProvider({
          id: "remote",
          title: "Remote",
          resources: ["issues"],
          list: () => Effect.succeed([]),
        });
      },
    },
  ]);
  expect(connectionProviders().map((entry) => entry.id)).toContain("remote");
  expect(registeredAgents().has("mixed")).toBe(true);
  expect(Effect.runSync(contributedTools).map((item) => item.name)).toContain("inspect");
  const stale = { owner: "previous" };
  expect(await Effect.runPromise(registry.request("mixed:local", stale))).toBe("local");
  await expect(Effect.runPromise(registry.request("mixed:remote", stale))).rejects.toThrow(
    "account changed",
  );
  await Effect.runPromise(Scope.close(scope, Exit.void));
  expect(registeredAgents().has("mixed")).toBe(false);
  expect(connectionProviders()).toEqual([]);
  expect(Effect.runSync(contributedTools)).toEqual([]);
});

function enableFixture(enabled: boolean) {
  followUiPreferences({ "otter:modules": JSON.stringify({ "extension:fixture": enabled }) });
}

it("reserves a disabled package's operations but starts and stops its services with the package", async () => {
  const events: string[] = [];
  const start = Effect.acquireRelease(
    Effect.sync(() => {
      events.push("start");
    }),
    () =>
      Effect.sync(() => {
        events.push("stop");
      }),
  );
  enableFixture(false);
  await activateExtensions([
    {
      manifest: manifest("fixture"),
      operations: { "fixture:read": () => Effect.succeed("value") },
      start,
    },
  ]);
  const read = () => Effect.runPromise(registry.request("fixture:read"));
  expect(events).toEqual([]);
  await expect(read()).rejects.toThrow("disabled");
  enableFixture(true);
  await vi.waitFor(() => expect(events).toEqual(["start"]));
  await expect(read()).resolves.toBe("value");
  followUiPreferences({ "otter:modules": JSON.stringify({ fixture: false }) });
  expect(events).toEqual(["start"]);
  await expect(read()).resolves.toBe("value");
  enableFixture(false);
  await expect(read()).rejects.toThrow("disabled");
  enableFixture(true);
  await vi.waitFor(() => expect(events).toEqual(["start", "stop", "start"]));
  await expect(read()).resolves.toBe("value");
  await Effect.runPromise(Scope.close(scope, Exit.void));
  expect(events).toEqual(["start", "stop", "start", "stop"]);
  enableFixture(false);
  enableFixture(true);
  expect(events).toHaveLength(4);
});

it("invalidates old operations, connections, tools and agent instances across a quick restart", async () => {
  const first = gate();
  const second = gate();
  const release = gate();
  const descriptor = manifest("fixture", ["read_fixture"], true);
  await activateExtensions([
    {
      manifest: {
        ...descriptor,
        contributes: {
          ...descriptor.contributes,
          connectionProviders: [{ id: "fixture", title: "Fixture" }],
        },
      },
      operations: {
        "fixture:read": () =>
          Effect.promise(async () => {
            first.resolve();
            await release.promise;
            return "old";
          }),
      },
      activate({ registerConnectionProvider, registerAgent, registerTools }) {
        registerAgent({
          kind: "fixture",
          displayName: "Fixture",
          deviceSecrets: ["pairing"],
          fields: {},
          defaults: { enabled: true, model: "" },
          create() {
            throw new Error("not used");
          },
        });
        registerTools([{ name: "read_fixture" } as AgentTool]);
        registerConnectionProvider({
          id: "fixture",
          title: "Fixture",
          resources: ["notes"],
          list: () =>
            Effect.promise(async () => {
              second.resolve();
              await release.promise;
              return [{ id: "personal", label: "Personal", signedIn: true, resources: [] }];
            }),
        });
      },
    },
  ]);
  const tool = Effect.runSync(contributedTools)[0];
  const type = registeredAgents().get("fixture");
  const read = Effect.runPromise(registry.request("fixture:read"));
  const connections = Effect.runPromise(registeredConnections());
  await Promise.all([first.promise, second.promise]);
  enableFixture(false);
  expect(registeredAgents().size).toBe(0);
  expect(registeredAgents("all").get("fixture")?.deviceSecrets).toEqual(["pairing"]);
  expect(Effect.runSync(contributedTools)).toEqual([]);
  expect(connectionProviders()).toEqual([]);
  enableFixture(true);
  release.resolve();
  await expect(read).rejects.toThrow("extension changed");
  expect(await connections).toEqual([]);
  expect(registeredAgents().get("fixture")).not.toBe(type);
  expect(Effect.runSync(contributedTools)[0]).not.toBe(tool);
  expect(await Effect.runPromise(registeredConnections())).toHaveLength(1);
});

it("leaves a failed restart disabled until a fresh activation succeeds", async () => {
  const starts = vi.fn();
  const cleanups = vi.fn();
  let fail = true;
  enableFixture(false);
  await activateExtensions([
    {
      manifest: manifest("fixture"),
      operations: { "fixture:read": () => Effect.succeed("ok") },
      start: Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => cleanups()));
        starts();
        if (fail) return yield* Effect.fail(new Error("broken"));
      }),
    },
  ]);
  enableFixture(true);
  await vi.waitFor(() => expect(cleanups).toHaveBeenCalledOnce());
  await expect(Effect.runPromise(registry.request("fixture:read"))).rejects.toThrow("disabled");
  fail = false;
  enableFixture(false);
  enableFixture(true);
  await vi.waitFor(() => expect(starts).toHaveBeenCalledTimes(2));
  expect(await Effect.runPromise(registry.request("fixture:read"))).toBe("ok");
});

it("observes a disable while the first scoped service is still starting", async () => {
  const opening = gate();
  const resume = gate();
  const stopped = gate();
  const activating = activateExtensions([
    {
      manifest: manifest("fixture"),
      operations: { "fixture:read": () => Effect.succeed(1) },
      start: Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(stopped.resolve));
        opening.resolve();
        yield* Effect.promise(() => resume.promise);
      }),
    },
  ]);
  await opening.promise;
  enableFixture(false);
  resume.resolve();
  await activating;
  await stopped.promise;
  await expect(Effect.runPromise(registry.request("fixture:read"))).rejects.toThrow("disabled");
});
