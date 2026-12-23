import { testPort } from "@otter/client/testing";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { KeybindingsFile } from "@otter/contracts/operations";
import { labelMoveCommand, labelMoveName } from "./commands";
import type { Keybinding } from "./store";

const rule = (name: string): Keybinding => ({ command: labelMoveCommand(name), key: "Mod+P" });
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
    realtime: owner ? "live" : "off",
    user: owner ? { id: owner, email: "a@test.com", picture: null, name: null } : null,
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
    rpc: testPort(async (name: string, params: KeybindingsFile & { owner: string | null }) => {
      if (name === "otter:getState") return pendingAccount ?? account(initial);
      if (name === "keybindings:read") return read(params);
      if (name === "keybindings:write") return write(params);
      throw new Error("Unexpected channel " + name);
    }),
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

const keys = (store: typeof import("./store"), command: Keybinding["command"]) =>
  store.keysOf(store.getKeybindings().rules, command);

it("saves only the commands that differ from their defaults, and resets one in one write", async () => {
  const { store, write, labels } = await fixture(null);
  await store.upsertKeybinding({ command: "agent.toggle", key: "mod+7" });
  expect(write).toHaveBeenLastCalledWith({
    owner: null,
    rules: [
      { command: "agent.toggle", key: "Mod+E" },
      { command: "agent.toggle", key: "Mod+7" },
      rule("device"),
    ],
  });
  await store.resetKeybinding("agent.toggle");
  expect(write).toHaveBeenLastCalledWith({ owner: null, rules: [rule("device")] });
  expect(write).toHaveBeenCalledTimes(2);
  expect(labels()).toEqual(["device"]);
  expect(keys(store, "agent.toggle")).toEqual(["Mod+E"]);
});

it("keeps a default shortcut removed after a reload", async () => {
  const { store, read, write, update } = await fixture();
  await store.removeKeybinding({ command: "message.archive", key: "E" });
  expect(keys(store, "message.archive")).toEqual([]);
  const { rules } = write.mock.lastCall![0];
  read.mockResolvedValueOnce({ rules });
  update();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2), { interval: 1 });
  expect(keys(store, "message.archive")).toEqual([]);
});

it("reads keys however they were capitalized, and skips what it can't", async () => {
  const { store, read, update } = await fixture();
  read.mockResolvedValueOnce({
    rules: [
      { command: "list.next", key: "arrowdown" },
      { command: "list.next", key: "g n" },
      { command: "message.archive", key: "mod+nonsense" },
      { command: "gone.command", key: "x" },
    ],
  });
  update();
  await vi.waitFor(() => expect(keys(store, "list.next")).toEqual(["ArrowDown", "G N"]), {
    interval: 1,
  });
  expect(keys(store, "message.archive")).toEqual(["E"]);
});
