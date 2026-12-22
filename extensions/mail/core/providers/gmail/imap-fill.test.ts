import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import type { SyncContext } from "../provider.ts";
import { fillOverImap } from "./imap-fill.ts";

const state = vi.hoisted(() => ({ rows: [] as { labelIds: string[] }[] }));
vi.mock("../../storage/database.ts", () => ({ atomic: <A>(work: A) => work }));
vi.mock("@otter/runtime/platform", async (original) => ({
  ...(await original<typeof import("@otter/runtime/platform")>()),
  platform: () => ({ google: { getAccessToken: async () => "token" }, log: () => {} }),
}));
vi.mock("@otter/runtime/connections/account-store", () => ({
  getAccount: () => Effect.succeed(null),
}));
vi.mock("../../storage/mail-store.ts", () => ({
  getLabels: () => Effect.sync(() => [{ id: "Label_1", name: "constructor", type: "user" }]),
  filterUnknownIds: (_account: string, ids: string[]) => Effect.succeed(ids),
  upsertMessages: (_account: string, rows: { labelIds: string[] }[]) =>
    Effect.sync(() => state.rows.push(...rows)),
}));
vi.mock("../../protocols/index.ts", async (original) => ({
  ...(await original<typeof import("../../protocols/index.ts")>()),
  connectImap: () =>
    Effect.succeed({
      list: () => Effect.succeed([{ path: "All", specialUse: "\\All" }]),
      select: () => Effect.void,
      search: () => Effect.succeed([1]),
      fetch: () =>
        Effect.succeed([
          {
            seq: 1,
            uid: 1,
            flags: ["\\Seen"],
            gmailId: 5n,
            gmailLabels: ["\\Inbox", "constructor"],
          },
        ]),
      logout: () => Effect.void,
    }),
}));

it("gives mail the label a user named after a built-in property", async () => {
  await Effect.runPromise(
    fillOverImap("me@gmail.test", {
      update() {},
      bumpRevision() {},
      assertActive() {},
      newMail: () => Effect.void,
    } satisfies SyncContext),
  );
  expect(state.rows.map((row) => row.labelIds)).toEqual([["INBOX", "Label_1"]]);
});
