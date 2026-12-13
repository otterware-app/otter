import { afterEach, expect, it, vi } from "vite-plus/test";
import type { KeybindingsFile } from "@otter/contracts/operations";
import { labelMoveCommand, labelMoveName, type KeybindingRule } from "./commands";

const rule = (name: string): KeybindingRule => ({ command: labelMoveCommand(name), key: "mod+p" });
const file = (name: string) => ({ rules: [rule(name)] });

function deferred<A = KeybindingsFile>() {
  let resolve!: (file: A) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<A>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function fixture(initial: string | null = "a", pendingAccount?: Promise<unknown>) {
  vi.resetModules();
  const events = new Map<string, (payload?: unknown) => void>();
  const account = (owner: string | null) => ({
    accountDataId: owner ?? undefined,
    user: owner ? { id: owner } : null,
  });
  const read = vi.fn(async (_params: unknown): Promise<KeybindingsFile> =>
    file(initial ?? "device"),
  );
  const write = vi.fn(async (params: KeybindingsFile & { owner: string | null }) => ({
    rules: params.rules,
  }));
  vi.stubGlobal("window", {});
  vi.stubGlobal("desktopBridge", {
    on: (name: string, handler: (payload?: unknown) => void) => {
      events.set(name, handler);
      return () => events.delete(name);
    },
    invoke: async (name: string, params: KeybindingsFile & { owner: string | null }) => {
      if (name === "otter:getState") return pendingAccount ?? account(initial);
      if (name === "keybindings:read") return read(params);
      if (name === "keybindings:write") return write(params);
      throw new Error("Unexpected channel " + name);
    },
  });
  const store = await import("./store");
  const labels = () =>
    store
      .getKeybindings()
      .rules.map((r) => labelMoveName(r.command))
      .filter(Boolean);
  const loaded = () =>
    vi.waitFor(() => expect(store.getKeybindings().loaded).toBe(true), { interval: 1 });
  if (pendingAccount) store.getKeybindings();
  else await loaded();
  return {
    store,
    labels,
    loaded,
    read,
    write,
    update: () => events.get("keybindings:updated")!(),
    select: (owner: string | null) => events.get("otter:state")!(account(owner)),
  };
}

afterEach(() => vi.unstubAllGlobals());

it("ignores an initial account read overtaken by a sign-in event", async () => {
  const first = deferred<{ accountDataId: string; user: { id: string } }>();
  const { labels, read, select, loaded } = await fixture("a", first.promise);
  read.mockResolvedValueOnce(file("b"));
  select("b");
  await loaded();
  first.resolve({ accountDataId: "a", user: { id: "a" } });
  await new Promise<void>((done) => setTimeout(done, 0));
  expect(read).toHaveBeenCalledExactlyOnceWith({ owner: "b" });
  expect(labels()).toEqual(["b"]);
});

it("clears label names immediately and drops a previous account's late shortcut load", async () => {
  const { store, labels, read, select, update, loaded } = await fixture();
  expect(labels()).toEqual(["a"]);
  const previous = store.getKeybindings();
  const stale = deferred();
  read.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(file("b"));
  update();
  select("b");
  expect(labels()).toEqual([]);
  expect(store.getKeybindings().owner).not.toBe(previous.owner);
  expect(store.getKeybindings().resolved).not.toContain(previous.resolved.at(-1));
  await loaded();
  expect(read).toHaveBeenLastCalledWith({ owner: "b" });
  expect(labels()).toEqual(["b"]);
  stale.resolve(file("a:late"));
  await new Promise<void>((done) => setTimeout(done, 0));
  expect(labels()).toEqual(["b"]);
});

it("tags a delayed write with its original owner and ignores its failure after switching", async () => {
  const { store, labels, read, write, loaded, select, update } = await fixture();
  const delayed = deferred();
  write.mockReturnValueOnce(delayed.promise);
  const edit = store.upsertKeybinding(rule("a:private"));
  expect(write).toHaveBeenCalledWith({
    owner: "a",
    rules: expect.arrayContaining([rule("a:private")]),
  });
  update();
  read.mockResolvedValueOnce(file("b"));
  select("b");
  await loaded();
  delayed.reject(new Error("The Otter account changed."));
  await edit;
  expect(labels()).toEqual(["b"]);
  expect(write).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledTimes(2);
});

it("never resubmits a pending edit under a new account while loading shortcuts", async () => {
  const { store, read, write, select, labels, loaded } = await fixture();
  const initial = deferred();
  read.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(file("c"));
  select("b");
  const edit = store.upsertKeybinding(rule("b:private"));
  select("c");
  await loaded();
  initial.resolve(file("b"));
  await edit;
  expect(write).not.toHaveBeenCalled();
  expect(labels()).toEqual(["c"]);
});

it("keeps a newer edit over a late read and an earlier failed save", async () => {
  const { store, read, write, labels, update } = await fixture();
  const stale = deferred(),
    first = deferred();
  read.mockReturnValueOnce(stale.promise);
  update();
  write.mockReturnValueOnce(first.promise);
  const earlier = store.upsertKeybinding(rule("a:earlier"), rule("a"));
  await store.upsertKeybinding(rule("a:latest"), rule("a:earlier"));
  stale.resolve(file("a:late"));
  first.reject(new Error("Disk full"));
  await earlier;
  expect(labels()).toEqual(["a:latest"]);
  expect(read).toHaveBeenCalledTimes(2);
});

it("reloads the last committed shortcuts after the latest write fails", async () => {
  const { store, labels, write } = await fixture();
  write.mockRejectedValueOnce(new Error("Disk full"));
  await expect(store.upsertKeybinding(rule("failed"))).rejects.toThrow("Disk full");
  await vi.waitFor(() => expect(labels()).toEqual(["a"]), { interval: 1 });
});

it("keeps standalone shortcuts and resets a command in one write", async () => {
  const { store, write, labels } = await fixture(null);
  await store.upsertKeybinding({ command: "agent.toggle", key: "mod+7" });
  write.mockClear();
  await store.resetKeybinding("agent.toggle");
  expect(write).toHaveBeenCalledExactlyOnceWith({ owner: null, rules: expect.any(Array) });
  expect(labels()).toEqual(["device"]);
  expect(
    store.getKeybindings().rules.filter((rule) => rule.command === "agent.toggle"),
  ).toMatchObject([{ key: "mod+e" }]);
});

it("won't finish a two-key label shortcut started in a previous account", async () => {
  const { store, read, select, loaded } = await fixture();
  await store.upsertKeybinding({ command: labelMoveCommand("private"), key: "g x" });
  const move = vi.fn();
  const window = new EventTarget();
  class FakeElement {
    closest = () => null;
  }
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", { activeElement: new FakeElement(), querySelectorAll: () => [] });
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.doMock("react", () => ({ useEffect: (run: () => void) => run() }));
  vi.doMock("@otter/client/use-latest", () => ({ useLatest: (current: unknown) => ({ current }) }));
  const press = (key: string) =>
    window.dispatchEvent(
      Object.assign(new Event("keydown"), {
        key,
        code: "",
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
      }),
    );
  try {
    const dispatch = await import("./dispatch");
    dispatch.useCommandHandlers({ "label.move": move });
    dispatch.useKeybindingDispatcher();
    press("g");
    press("x");
    expect(move).toHaveBeenCalledWith(expect.anything(), "private");
    move.mockClear();
    press("g");
    read.mockResolvedValueOnce(file("b"));
    select("b");
    await loaded();
    press("x");
    expect(move).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock("react");
    vi.doUnmock("@otter/client/use-latest");
  }
});
