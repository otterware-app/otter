import * as Effect from "effect/Effect";
import { afterEach, expect, it } from "vite-plus/test";
import { draftSession } from "./draft-sessions.ts";
import { closeMailbox, closeMailboxes } from "@otter/runtime/connections/session";

afterEach(() => Effect.runPromise(closeMailboxes));

it("doesn't reuse the version or message id of another mailbox's draft", async () => {
  const first = draftSession("first", "composer");
  const second = draftSession("second", "composer");
  first.remember("d", "1", "m1");
  second.remember("d", "2", "m2");
  expect(first.saved("d")).toEqual({ fingerprint: "1", messageId: "m1" });
  first.forget("d");
  expect(second.saved("d")).toEqual({ fingerprint: "2", messageId: "m2" });
  await Effect.runPromise(closeMailbox("second"));
  const reopened = draftSession("second", "composer");
  expect(reopened.draftId).toBeUndefined();
  expect(reopened.saved("d")).toBeUndefined();
});

it("serializes the same draft across windows while another mailbox remains independent", async () => {
  const first = Effect.runFork(draftSession("a", "window1", "same").run(Effect.never));
  const order: string[] = [];
  const edit = (account: string) =>
    Effect.runPromise(
      draftSession(account, "window2", "same").run(Effect.sync(() => order.push(account))),
    );
  const queued = edit("a");
  await edit("b");
  expect(order).toEqual(["b"]);
  first.interruptUnsafe();
  await queued;
  expect(order).toEqual(["b", "a"]);
});
