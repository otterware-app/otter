import { beforeEach, expect, it, vi } from "vite-plus/test";

import type { ProvidersState, ProviderSnapshot } from "@otter/extension-agents/client/api";
import { agentChoices, type AgentChoice } from "./agent-choice";

const mocks = vi.hoisted(() => ({ updateSettings: vi.fn(), add: vi.fn(), error: vi.fn() }));
vi.mock("@otter/extension-agents/client/api", () => ({ agentApi: mocks }));
vi.mock("@otter/ui/components/toast", () => ({ toast: { error: mocks.error } }));

function provider(id: string, patch: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    id,
    kind: "demo",
    name: id,
    avatar: null,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: 1,
    models: [],
    model: null,
    sessions: false,
    forks: false,
    titles: false,
    liveBrowser: false,
    otherSessions: false,
    settings: { enabled: true, model: "" },
    ...patch,
  };
}
const state: ProvidersState = {
  providers: [provider("a", { status: "error" }), provider("b"), provider("c")],
  selected: "a",
  kinds: [],
  others: [],
};

function setup() {
  let current = true;
  const commit = vi.fn();
  let view: AgentChoice = { adding: false, connecting: null };
  const choice = agentChoices(
    () => current,
    commit,
    (update) => {
      view = update;
    },
  );
  const unmount = choice.mount();
  return {
    ...choice,
    unmount,
    commit,
    view: () => view,
    leave: () => {
      current = false;
    },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateSettings.mockImplementation(async ({ selected }) => ({ ...state, selected }));
  mocks.add.mockResolvedValue({ id: "new", state });
});

it("waits for all checks before the first suggestion and never overwrites a manual choice", async () => {
  const choice = setup();
  await choice.suggest({
    ...state,
    providers: [...state.providers, provider("d", { checkedAt: null })],
  });
  await choice.suggest({ ...state, selected: "c" });
  expect(mocks.updateSettings).not.toHaveBeenCalled();
  await choice.suggest(state);
  await choice.suggest(state);
  expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({ selected: "b" });
  const manual = setup();
  await manual.pick("c");
  await manual.suggest(state);
  expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
  expect(mocks.updateSettings).toHaveBeenLastCalledWith({ selected: "c" });
});

it("does not apply late responses over a newer agent choice", async () => {
  const choice = setup();
  let resolve!: (state: ProvidersState) => void;
  mocks.updateSettings.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const pending = choice.pick("b");
  await choice.pick("c");
  resolve({ ...state, selected: "b" });
  await pending;
  expect(choice.commit).toHaveBeenCalledExactlyOnceWith({ ...state, selected: "c" });
});

it("rejects a late Connect completion after closing and reopening the same form", () => {
  const choice = setup();
  choice.toggle("b");
  const original = choice.view().connecting!;
  choice.toggle("b");
  choice.toggle("b");
  original.complete();
  expect(mocks.updateSettings).not.toHaveBeenCalled();
  choice.view().connecting!.complete();
  expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({ selected: "b" });
  expect(choice.view().connecting).toBeNull();
});

it("does not select an agent or install its state after the account changes", async () => {
  const choice = setup();
  const result = choice.add("demo", false);
  choice.leave();
  await result;
  expect(choice.commit).not.toHaveBeenCalled();
  expect(mocks.updateSettings).not.toHaveBeenCalled();
});

it("starts a single connection for a new agent and ignores a callback after leaving", async () => {
  const choice = setup();
  await Promise.all([choice.add("demo", true), choice.add("demo", true)]);
  expect(mocks.add).toHaveBeenCalledOnce();
  expect(choice.view().adding).toBe(false);
  expect(choice.view().connecting?.id).toBe("new");
  choice.leave();
  choice.view().connecting?.complete();
  expect(mocks.updateSettings).not.toHaveBeenCalled();
});

it("drops a late agent callback when setup has already ended for the same owner", async () => {
  const choice = setup();
  choice.toggle("b");
  const connection = choice.view().connecting!;
  choice.unmount();
  connection.complete();
  await choice.add("demo", false);
  expect(mocks.updateSettings).not.toHaveBeenCalled();
  expect(mocks.add).not.toHaveBeenCalled();
});
