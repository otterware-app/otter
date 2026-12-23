import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { gate } from "./testing.ts";
import { readSettings, onSettingsChanged, changeSettings } from "./preferences/settings-store.ts";
import { type Platform } from "./platform.ts";
import { setTestHost } from "./test-host.ts";
import { localState } from "./local-state.ts";
import { serialBy, serialByKeys } from "./serial.ts";

function host() {
  const files = {
    read: vi.fn(async (_name: string): Promise<Uint8Array | null> => null),
    write: vi.fn(async (_name: string, _data: string | Uint8Array) => {}),
  };
  setTestHost({ files } as unknown as Platform);
  return files;
}

describe("local state", () => {
  it("shares the first read and applies concurrent changes in order", async () => {
    const files = host();
    const state = localState<{ ids: number[] }>("test.json", () => ({ ids: [] }));
    const ids = Array.from({ length: 30 }, (_, i) => i);
    await Promise.all(
      ids.map((i) => Effect.runPromise(state.modify((value) => [i, { ids: [...value.ids, i] }]))),
    );
    expect((await Effect.runPromise(state.read)).ids).toEqual(ids);
    expect(files.read).toHaveBeenCalledOnce();
    expect(files.write).toHaveBeenCalledTimes(ids.length);
    host();
    expect((await Effect.runPromise(state.read)).ids).toEqual([]);
  });

  it("keeps queued readers from loading the next host after a stale read", async () => {
    const first = host();
    const waiting = gate();
    first.read.mockReturnValueOnce(waiting.promise.then(() => null));
    const publish = vi.fn();
    const state = localState<{ name: string }>("local.json", (v) => v ?? { name: "" }, publish);
    const reads = Promise.allSettled([
      Effect.runPromise(state.read),
      Effect.runPromise(state.read),
    ]);
    await vi.waitFor(() => expect(first.read).toHaveBeenCalledOnce());
    const next = host();
    next.read.mockResolvedValue(new TextEncoder().encode('{"name":"new"}'));
    waiting.resolve();
    expect((await reads).map((outcome) => outcome.status)).toEqual(["rejected", "rejected"]);
    expect(next.read).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    await expect(Effect.runPromise(state.read)).resolves.toEqual({ name: "new" });
  });

  it("restores a stale account write before handing the file to the next writer", async () => {
    const files = host();
    const publish = vi.fn();
    const state = localState<{ name: string }>("prefs.json", () => ({ name: "original" }), publish);
    const started = gate(),
      release = gate();
    files.write.mockImplementationOnce(() => {
      started.resolve();
      return release.promise;
    });
    let signedIn = true;
    const write = Effect.runPromise(
      state.modify(
        () => [true, { name: "stale" }],
        () => {
          if (!signedIn) throw new Error("signed out");
        },
      ),
    );
    await started.promise;
    signedIn = false;
    const next = Effect.runPromise(state.modify((before) => [before.name, { name: "new" }]));
    release.resolve();
    await expect(write).rejects.toThrow("signed out");
    expect(await next).toBe("original");
    expect(files.write.mock.calls.map(([, value]) => JSON.parse(String(value)).name)).toEqual([
      "stale",
      "original",
      "new",
    ]);
    expect(publish.mock.calls.map(([value]) => value.name)).toEqual(["original", "new"]);
  });

  it("retains the persisted settings after a failed change and allows the next change", async () => {
    const files = host();
    const notice = vi.fn();
    const dispose = onSettingsChanged(notice);
    try {
      const current = await Effect.runPromise(readSettings);
      files.write.mockRejectedValueOnce(new Error("Disk full"));
      await expect(Effect.runPromise(changeSettings({ usageAnalytics: true }))).rejects.toThrow(
        "Disk full",
      );
      expect(await Effect.runPromise(readSettings)).toEqual(current);
      expect(notice).not.toHaveBeenCalled();
      const saved = await Effect.runPromise(changeSettings({ notificationsMode: "off" }));
      expect(saved).toEqual({ ...current, notificationsMode: "off" });
      expect(notice).toHaveBeenCalledOnce();
    } finally {
      dispose();
    }
  });

  it("keeps a reader on the last committed version while a new one is being written", async () => {
    const files = host();
    const current = await Effect.runPromise(readSettings);
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    files.write.mockImplementationOnce(() => pending);
    const change = Effect.runPromise(changeSettings({ usageAnalytics: true }));
    await vi.waitFor(() => expect(files.write).toHaveBeenCalledOnce());
    expect(await Effect.runPromise(readSettings)).toEqual(current);
    finish();
    expect((await change).usageAnalytics).toBe(true);
    expect((await Effect.runPromise(readSettings)).usageAnalytics).toBe(true);
  });

  it("keeps independent keys moving after a failure or interruption", async () => {
    const serial = serialBy<string>();
    const pending = Effect.runFork(serial("saving", Effect.never));
    const later = Effect.runPromise(serial("saving", Effect.succeed(2)));
    await expect(
      Effect.runPromise(serial("another", Effect.fail(new Error("gone")))),
    ).rejects.toThrow("gone");
    await expect(Effect.runPromise(serial("another", Effect.succeed(1)))).resolves.toEqual(1);
    pending.interruptUnsafe();
    await expect(later).resolves.toEqual(2);
  });
});

it("orders overlapping batches without blocking unrelated work", async () => {
  const serial = serialByKeys<string>();
  const calls: string[] = [];
  const one = Effect.runFork(serial(["a", "b", "a"], Effect.never));
  const two = Effect.runPromise(
    serial(
      ["c", "b"],
      Effect.sync(() => calls.push("two")),
    ),
  );
  const three = Effect.runPromise(
    serial(
      ["c", "a"],
      Effect.sync(() => calls.push("three")),
    ),
  );
  await Effect.runPromise(
    serial(
      ["d"],
      Effect.sync(() => calls.push("unrelated")),
    ),
  );
  expect(calls).toEqual(["unrelated"]);
  one.interruptUnsafe();
  await Promise.all([two, three]);
  expect(calls).toEqual(["unrelated", "two", "three"]);
});

it("keeps the original reservation when a waiting write is cancelled", async () => {
  const serial = serialByKeys<string>();
  const one = Effect.runFork(serial(["a"], Effect.never));
  const two = Effect.runFork(serial(["a", "b"], Effect.never));
  const write = vi.fn();
  const three = Effect.runPromise(serial(["a"], Effect.sync(write)));
  two.interruptUnsafe();
  await Effect.runPromise(serial(["b"], Effect.void));
  expect(write).not.toHaveBeenCalled();
  one.interruptUnsafe();
  await three;
  expect(write).toHaveBeenCalledOnce();
});
