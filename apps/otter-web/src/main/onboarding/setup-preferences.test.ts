import { beforeEach, expect, it, vi } from "vite-plus/test";

import { DEFAULT_SETTINGS } from "@otter/contracts";
import { setupPreferences } from "./setup-preferences";

const { load, save, error } = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), error: vi.fn() }));
vi.mock("@otter/client/mail/api", () => ({
  mailApi: { getSyncSettings: load, setSyncSettings: save },
}));
vi.mock("@otter/ui/components/toast", () => ({ toast: { error } }));

function deferred() {
  let resolve!: (settings: typeof DEFAULT_SETTINGS) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<typeof DEFAULT_SETTINGS>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const original = { ...DEFAULT_SETTINGS, launchAtLogin: false };
const notified = { ...original, notificationsMode: "all" as const };
const both = { ...notified, launchAtLogin: true };
beforeEach(() => vi.clearAllMocks());

it("keeps a slow initial load from undoing a committed preference", async () => {
  const start = deferred();
  load.mockReturnValueOnce(start.promise);
  save.mockResolvedValueOnce(notified);
  const render = vi.fn();
  const preferences = setupPreferences(render);
  const loading = preferences.load();
  await preferences.update({ notificationsMode: "all" });
  start.resolve(original);
  await loading;
  expect(render).toHaveBeenLastCalledWith(notified);
});

it("keeps later optimistic changes visible and rolls back only the failed patch", async () => {
  const one = deferred(),
    two = deferred();
  save.mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise);
  const render = vi.fn();
  const preferences = setupPreferences(render);
  preferences.sync(original);
  const first = preferences.update({ notificationsMode: "all" });
  const second = preferences.update({ launchAtLogin: true });
  expect(render).toHaveBeenLastCalledWith(both);
  one.resolve(notified);
  await first;
  expect(render).toHaveBeenLastCalledWith(both);
  two.reject(new Error("not saved"));
  await second;
  expect(render).toHaveBeenLastCalledWith(notified);
  expect(error).toHaveBeenCalledOnce();
});

it("ignores an older acknowledgement after a later saved snapshot", async () => {
  const one = deferred();
  save.mockReturnValueOnce(one.promise).mockResolvedValueOnce(both);
  const render = vi.fn();
  const preferences = setupPreferences(render);
  preferences.sync(original);
  const first = preferences.update({ notificationsMode: "all" });
  await preferences.update({ launchAtLogin: true });
  one.resolve(notified);
  await first;
  expect(render).toHaveBeenLastCalledWith(both);
});

it("drops delayed errors and settings callbacks after leaving the step", async () => {
  const start = deferred(),
    change = deferred();
  load.mockReturnValueOnce(start.promise);
  save.mockReturnValueOnce(change.promise);
  const render = vi.fn();
  const preferences = setupPreferences(render);
  const reading = preferences.load();
  const writing = preferences.update({ notificationsMode: "all" });
  preferences.close();
  start.resolve(original);
  change.reject(new Error("owner changed"));
  await Promise.all([reading, writing]);
  preferences.sync(both);
  await preferences.update({ notificationsMode: "inbox" });
  expect(error).not.toHaveBeenCalled();
  expect(render).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledOnce();
});

it("keeps a newer remote settings event over a delayed write acknowledgement", async () => {
  const write = deferred();
  save.mockReturnValueOnce(write.promise);
  const render = vi.fn();
  const preferences = setupPreferences(render);
  preferences.sync(original);
  const request = preferences.update({ notificationsMode: "all" });
  preferences.sync(notified);
  const remote = { ...notified, notificationsMode: "off" as const };
  preferences.sync(remote);
  write.resolve(notified);
  await request;
  expect(render).toHaveBeenLastCalledWith(remote);
});
