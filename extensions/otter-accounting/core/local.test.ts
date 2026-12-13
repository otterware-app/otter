import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { setPlatform, type Platform } from "@otter/core/testing";

import { keepWaiting, stopWaiting, waiting, type Waiting } from "./local.ts";

function setup() {
  const files = {
    read: async () => null,
    write: vi.fn(async (_name: string, _data: string) => {}),
  };
  setPlatform({ files } as unknown as Platform);
  return files;
}
function entry(user: string, key: string): Waiting {
  return {
    user,
    workspace: "one",
    at: Date.now(),
    input: {
      key,
      accountId: "account",
      bookedOn: "2026-03-03",
      amountMinor: 250,
      description: "coffee",
    },
  };
}
it("serializes concurrent entries and isolates equal keys belonging to different accounts", async () => {
  const files = setup();
  const a = entry("a", "entry123"),
    b = entry("b", "entry123"),
    c = entry("a", "entry456");
  await Promise.all([a, b, c].map((item) => Effect.runPromise(keepWaiting(item))));
  await Effect.runPromise(stopWaiting("a", a.input.key));
  expect(await Effect.runPromise(waiting("a"))).toEqual([c]);
  expect(await Effect.runPromise(waiting("b"))).toEqual([b]);
  expect(JSON.parse(files.write.mock.calls.at(-1)![1])).toEqual([b, c]);
});
it("never marks an entry as queued if it couldn't be saved", async () => {
  const files = setup();
  files.write.mockRejectedValueOnce(new Error("disk full"));
  await expect(Effect.runPromise(keepWaiting(entry("a", "entry123")))).rejects.toThrow("disk full");
  expect(await Effect.runPromise(waiting("a"))).toEqual([]);
  const next = entry("a", "entry456");
  await Effect.runPromise(keepWaiting(next));
  expect(await Effect.runPromise(waiting("a"))).toEqual([next]);
});
