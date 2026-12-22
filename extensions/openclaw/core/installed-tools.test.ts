import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { AgentTool, ToolCaller } from "@otter/core/extension-kit";
import { callGatewayTool, gatewayTools } from "./installed-tools.ts";

const fixture = vi.hoisted(() => ({ tools: [] as AgentTool[], run: vi.fn() }));
vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  agentTools: () => Effect.sync(() => fixture.tools),
  runAgentTool: fixture.run,
}));

const caller = (): ToolCaller => ({ mode: () => "approval-required", turn: () => null });
function tool(name: string): AgentTool {
  return {
    name,
    title: "A project",
    description: "A local task.",
    input: {
      type: "object",
      properties: { project: { type: "string", description: "A private project" } },
    },
    run() {
      throw new Error("Should use the host's approval path.");
    },
  };
}

const signal = new AbortController().signal;
const decodeList = S.decodeUnknownSync(
  S.Struct({
    tools: S.Array(S.Struct({ name: S.String, handle: S.String })),
    next: S.optional(S.Finite),
  }),
);
const list = async (client: ToolCaller, offset = 0) => {
  const response = await Effect.runPromise(
    callGatewayTool(client, "ext_list_tools", { offset }, signal),
  );
  expect(response.isError).toBe(false);
  return decodeList(JSON.parse(response.text));
};
const parameters = { connectionId: "work", title: "A task" };
const use = (client: ToolCaller, handle: string) =>
  Effect.runPromise(callGatewayTool(client, "ext_run_tool", { handle, parameters }, signal));

beforeEach(() => {
  fixture.tools = [tool("ext_studio_issues_create")];
  fixture.run.mockReset().mockReturnValue(Effect.succeed({ isError: false, text: "saved" }));
});

it("offers only fixed gateway names and never includes project names in an idle poll", () => {
  const client = caller();
  const offer = Effect.runSync(gatewayTools(client));
  expect(offer.map((t) => t.name)).toEqual(["ext_list_tools", "ext_run_tool"]);
  expect(JSON.stringify(offer)).not.toContain("A private project");
  fixture.tools = [tool("list_connections")];
  expect(Effect.runSync(gatewayTools(client)).map((t) => t.name)).toEqual(["list_connections"]);
});

it("uses the original tool with the initiating caller, arguments and cancellation", async () => {
  const client = caller();
  const handle = (await list(client)).tools[0]!.handle;
  await expect(use(client, handle)).resolves.toEqual({ isError: false, text: "saved" });
  expect(fixture.run).toHaveBeenCalledExactlyOnceWith(
    client,
    "ext_studio_issues_create",
    parameters,
    signal,
  );
});

it("cannot use a direct name or replay a handle into another chat or a replacement tool", async () => {
  const client = caller();
  const handle = (await list(client)).tools[0]!.handle;
  expect((await use(caller(), handle)).isError).toBe(true);
  expect(
    (
      await Effect.runPromise(
        callGatewayTool(client, "ext_studio_issues_create", parameters, signal),
      )
    ).isError,
  ).toBe(true);
  fixture.tools = [tool("ext_studio_issues_create")];
  expect((await use(client, handle)).isError).toBe(true);
  const next = (await list(client)).tools[0]!.handle;
  expect(next).not.toBe(handle);
  fixture.tools = [];
  expect((await use(client, next)).isError).toBe(true);
  expect(fixture.run).not.toHaveBeenCalled();
});

it("limits a page to five installed definitions and stays out of ordinary tool calls", async () => {
  const client = caller();
  fixture.tools = [
    tool("list_accounts"),
    ...Array.from({ length: 6 }, (_, i) => tool("ext_team_projects_action" + i)),
  ];
  const first = await list(client);
  expect(first.tools).toHaveLength(5);
  expect(first.next).toBe(5);
  expect((await list(client, first.next)).tools).toHaveLength(1);
  const result = await Effect.runPromise(callGatewayTool(client, "list_accounts", {}, signal));
  expect(result.isError).toBe(false);
  expect(fixture.run).toHaveBeenCalledWith(client, "list_accounts", {}, signal);
});
