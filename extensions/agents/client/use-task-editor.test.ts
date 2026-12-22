// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { AgentScheduledTasks, ScheduledTask } from "@otter/contracts/scheduled";
import { setHost, type Host } from "@otter/client/host";
import { createElement, type PropsWithChildren } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { agentApi, type ProviderSnapshot } from "./api.ts";
import { useChats } from "./chat-state.ts";
import { useTaskEditor } from "./scheduled-editor.ts";

const agent: AgentScheduledTasks = {
  provider: "oc",
  tasks: [],
  channels: [{ id: "slack", label: "Slack", accounts: ["work"] }],
  can: { create: true, deliverToOtter: true, webhooks: true, history: true, timeZones: true },
};
const provider = {
  id: "oc",
  kind: "openclaw",
  name: "Gateway",
  settings: {},
  models: [
    { slug: "main", name: "Main" },
    { slug: "ops", name: "Ops" },
  ],
} as unknown as ProviderSnapshot;
const task: ScheduledTask = {
  provider: "oc",
  id: "t1",
  agent: "ops",
  name: "Digest",
  prompt: "Sum up",
  schedule: { kind: "cron", expr: "0 9 1 1 *", tz: "Mars/Base" },
  enabled: true,
  running: false,
  delivery: { kind: "none" },
  model: "fast",
  revision: "r1",
};

const notice = vi.fn();
const onCreated = vi.fn();
const save = vi.spyOn(agentApi, "saveScheduledTask");
vi.spyOn(agentApi, "scheduledModels").mockResolvedValue({ models: [] });

beforeEach(() => {
  vi.clearAllMocks();
  save.mockResolvedValue({ id: "new-id" });
  setHost({ notice } as unknown as Host);
  useChats.setState({ owner: { id: "copy", userId: "user", legacy: false } });
});
afterEach(cleanup);

function edit(edited: ScheduledTask | null, agents = [agent]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(
    () =>
      useTaskEditor({
        task: edited,
        agents,
        providers: [provider],
        subAgents: () => true,
        onCreated,
      }),
    {
      wrapper: ({ children }: PropsWithChildren) =>
        createElement(QueryClientProvider, { client }, children),
    },
  ).result;
}
const saveFails = async (editor: ReturnType<typeof edit>) => {
  let error: unknown;
  await act(async () => {
    error = await editor.current.save().catch((e: unknown) => e);
  });
  return (error as Error).message;
};

it("starts a new task on the first agent, daily, with its results in a new chat", () => {
  const { current } = edit(null);
  expect(current).toMatchObject({
    owner: "oc|main",
    agentId: "main",
    ownerKind: "openclaw",
    ownerName: "Gateway",
    name: "",
    prompt: "",
    asksPrompt: true,
    routes: true,
    zoned: true,
    needsDeliveries: false,
    picksModel: false,
    modelValue: "agent",
    destination: { pick: "new-chat" },
    error: null,
    busy: false,
  });
  expect(current.owners.map((o) => o.value)).toEqual(["oc|main", "oc|ops"]);
  expect(current.when.repeat).toBe("daily");
  expect(current.summary).toMatch(/^Every day at /);
});

it("says what's missing, in order, and clears it on the next edit", async () => {
  const editor = edit(null);
  act(() => editor.current.setWhen({ time: "" }));
  act(() => editor.current.setDestination({ pick: "webhook", to: "", account: "", url: "x" }));
  expect(editor.current.summary).toBeNull();
  expect(await saveFails(editor)).toBe("Give it a name.");
  expect(editor.current.error).toBe("Give it a name.");
  act(() => editor.current.setName(" Digest "));
  expect(editor.current.error).toBeNull();
  expect(await saveFails(editor)).toBe("Say what the agent should do.");
  act(() => editor.current.setPrompt("Go"));
  expect(await saveFails(editor)).toBe("Pick a time.");
  act(() => editor.current.setWhen({ time: "08:00" }));
  expect(await saveFails(editor)).toBe("A webhook needs an http(s) address.");
  act(() => editor.current.setOwner("oc|ops"));
  expect(editor.current.error).toBe("A webhook needs an http(s) address.");
  expect(editor.current.destination.pick).toBe("new-chat");
  expect(save).not.toHaveBeenCalled();
});

it("saves a new task trimmed, says so, and gives its key", async () => {
  const editor = edit(null);
  act(() => {
    editor.current.setName(" Digest ");
    editor.current.setPrompt(" Go ");
    editor.current.setWhen({ time: "08:30" });
    editor.current.setZone("agent");
  });
  await act(() => editor.current.save());
  expect(save.mock.calls).toStrictEqual([
    [
      "oc",
      null,
      {
        name: "Digest",
        prompt: "Go",
        schedule: { kind: "cron", expr: "30 8 * * *" },
        agent: "main",
        resultsTo: { kind: "new-chat" },
      },
    ],
  ]);
  expect(notice).toHaveBeenCalledWith({ tone: "success", title: "Digest is scheduled" });
  expect(onCreated).toHaveBeenCalledWith("oc:new-id");
  expect(editor.current.busy).toBe(false);
});

it("sends an untouched schedule back as it was, and only what changed", async () => {
  const editor = edit(task);
  expect(editor.current).toMatchObject({ agentId: "ops", modelValue: "fast", picksModel: true });
  expect(editor.current.summary).toBe("Cron 0 9 1 1 * (Mars/Base)");
  await act(() => editor.current.save());
  act(() => editor.current.setModel("agent"));
  await act(() => editor.current.save());
  const same = {
    name: "Digest",
    prompt: "Sum up",
    schedule: task.schedule,
    resultsTo: { kind: "off" },
    revision: "r1",
  };
  expect(save.mock.calls).toStrictEqual([
    ["oc", "t1", same],
    ["oc", "t1", { ...same, model: null }],
  ]);
  expect(notice).toHaveBeenCalledWith({ tone: "success", title: "Saved" });
  expect(onCreated).not.toHaveBeenCalled();
});

it("leaves out what the task or its agent has none of", async () => {
  const limited: AgentScheduledTasks = {
    ...agent,
    channels: [],
    can: { create: true, deliverToOtter: false, webhooks: false, history: true, timeZones: false },
  };
  const { prompt: _prompt, ...promptless } = task;
  const editor = edit({ ...promptless, delivery: { kind: "none" } }, [limited]);
  expect(editor.current).toMatchObject({
    asksPrompt: false,
    routes: false,
    zoned: false,
    picksModel: false,
    needsDeliveries: true,
  });
  act(() => editor.current.setWhen({ repeat: "daily", time: "07:00" }));
  await act(() => editor.current.save());
  expect(save.mock.calls[0]![2]).toStrictEqual({
    name: "Digest",
    schedule: { kind: "cron", expr: "0 7 * * *" },
    revision: "r1",
  });
});

it("shows why a save failed, and says nothing once the account changed", async () => {
  const editor = edit(task);
  save.mockRejectedValueOnce(new Error("The gateway refused it"));
  expect(await saveFails(editor)).toBe("The gateway refused it");
  expect(editor.current).toMatchObject({ error: "The gateway refused it", busy: false });

  const { save: staleSave } = editor.current;
  save.mockImplementationOnce(async () => {
    useChats.setState({ owner: { id: "other", userId: "user", legacy: false } });
    throw new Error("Late");
  });
  await act(() => staleSave());
  expect(notice).not.toHaveBeenCalled();
  await expect(staleSave()).rejects.toThrow("The Otter account changed.");
});
