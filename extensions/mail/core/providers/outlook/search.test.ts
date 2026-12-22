import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { answering } from "@otter/runtime/testing";
import { search } from "./search.ts";

const graph = vi.hoisted(() => vi.fn(async (_account: string, _path: string) => ({ value: [] })));
vi.mock("@otter/runtime/connections/graph", async (original) => ({
  ...(await original()),
  askGraph: (_answer: unknown, account: string, path: string) => answering(graph)(account, path),
}));
vi.mock("../../storage/mail-store.ts", () => ({
  getKv: () => Effect.sync(() => null),
  setKv: () => Effect.sync(() => {}),
}));

it("searches the folder a query names, even one named after a built-in property", async () => {
  const labels = [{ id: "folder:f1", name: "Constructor" }];
  await Effect.runPromise(search("me@contoso.test", "in:constructor", undefined, 10, labels));
  expect(graph.mock.lastCall![1]).toMatch(/^\/me\/mailFolders\/f1\/messages\?/);
  await Effect.runPromise(search("me@contoso.test", "is:constructor", undefined, 10, labels));
  expect(graph.mock.lastCall![1]).toMatch(/^\/me\/messages\?/);
});
