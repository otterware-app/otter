import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("./logger.ts", () => ({ logger: { error: () => {}, info: () => {} } }));

import {
  activateExtensions as install,
  registeredAgents,
  type CoreExtension,
} from "./extensions.ts";
import { createRouter } from "./ipc.ts";
import { followUiPreferences } from "./modules.ts";
import { setPlatform, type Platform } from "./platform.ts";
import { contributedTools, registerAgentTools } from "../agents/tools/contributed.ts";
import { agentTools, type AgentTool } from "../agents/tools/index.ts";
import type { AgentType } from "../agents/types.ts";

let router: ReturnType<typeof createRouter>;
let scope: Scope.Closeable;
const activateExtensions = (list: CoreExtension[]) =>
  Effect.runPromise(Scope.provide(install(router, list), scope));
beforeEach(() => {
  router = createRouter();
  scope = Scope.makeUnsafe();
});
afterEach(() => Effect.runPromise(Scope.close(scope, Exit.void)));

const manifest = (id: string) => ({
  id,
  name: id,
  description: id,
  category: "mail" as const,
  dataUse: "",
});

describe("activating extensions", () => {
  it("drops what an extension registered when it fails, and keeps the others", async () => {
    await activateExtensions([
      {
        manifest: manifest("broken"),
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
    expect(router.channels().includes("broken:one")).toBe(false);
    expect(registeredAgents().has("broken")).toBe(false);
    expect(router.channels().includes("fine:one")).toBe(true);
  });

  it("refuses a channel another part of the app serves", async () => {
    router.contribute("taken:channel", () => Effect.succeed("core's"));
    await activateExtensions([
      {
        manifest: manifest("greedy"),
        operations: { "taken:channel": () => Effect.succeed("greedy's") },
      },
    ]);
    expect(await Effect.runPromise(router.request("taken:channel"))).toBe("core's");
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
    expect(await Effect.runPromise(router.request("shared:request"))).toBe("first");
    await Effect.runPromise(Scope.close(scope, Exit.void));
    expect(freed).toEqual(["second", "first"]);
    expect(router.channels()).toEqual([]);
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
      {
        manifest: manifest("ledger"),
        activate({ registerTools }) {
          registerTools([tool("read_ledger")]);
        },
      },
      {
        manifest: manifest("copycat"),
        activate({ registerTools }) {
          registerTools([tool("its_own")]);
          registerTools([tool("read_ledger")]);
        },
      },
      {
        manifest: manifest("mail-thief"),
        activate({ registerTools }) {
          registerTools([tool("search_mail")]);
        },
      },
    ]);
    const names = agentTools({ mode: () => "full-access", turn: () => null }).map((t) => t.name);
    expect(names.filter((n) => n === "read_ledger")).toHaveLength(1);
    expect(names.filter((n) => n === "search_mail")).toHaveLength(1);
    expect(names).not.toContain("its_own");
  });

  it("gives an extension's tools only while the user has it on: its Lab, then its module", async () => {
    const host = { releaseTrack: "dev" } as Platform;
    setPlatform(host);
    const tools = () =>
      agentTools({ mode: () => "full-access", turn: () => null }).map((t) => t.name);
    await activateExtensions([
      {
        manifest: {
          ...manifest("books"),
          lab: "modules:accounting",
          contributes: { workspaces: [{ id: "books", title: "Books" }] },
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
      "otter:modules": JSON.stringify({ books: false }),
    });
    expect(tools()).not.toContain("read_books");
    // The Lab is not on stable builds: there it is off, whatever was chosen.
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
  expect(await Effect.runPromise(router.request("healthy:run"))).toBe("ok");
  await Effect.runPromise(Scope.close(scope, Exit.void));
  expect(finished).toHaveBeenCalledOnce();
  expect(router.channels()).toEqual([]);
});

it("ties registrations and their disposers to the host that activated them", async () => {
  setPlatform({ releaseTrack: "dev" } as Platform);
  const tool = { name: "fixture" } as AgentTool;
  const extension = {
    manifest: manifest("fixture"),
    activate({ registerAgent, registerTools }) {
      registerAgent({ kind: "fixture" } as AgentType);
      registerTools([tool]);
    },
  } satisfies CoreExtension;
  await activateExtensions([extension]);
  const first = scope;
  expect(registeredAgents().has("fixture")).toBe(true);
  expect(contributedTools()).toEqual([tool]);
  setPlatform({ releaseTrack: "dev" } as Platform);
  expect(registeredAgents().size).toBe(0);
  expect(contributedTools()).toEqual([]);
  scope = Scope.makeUnsafe();
  await activateExtensions([extension]);
  await Effect.runPromise(Scope.close(first, Exit.void));
  const drop = registerAgentTools([{ ...tool, name: "temporary" }], () => true);
  drop();
  drop();
  expect(registeredAgents().has("fixture")).toBe(true);
  expect(contributedTools()).toEqual([tool]);
});
