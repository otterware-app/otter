import { mockHttp } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import * as store from "@otter/extension-mail/core/storage/mail-store";
import { findDraftIdByMessageId } from "@otter/extension-mail/core/providers/gmail/drafts";
import { mapMessageSummary } from "@otter/extension-mail/core/providers/gmail/decode";
import { syncGmail } from "@otter/extension-mail/core/providers/gmail/sync";

const account = "me@example.test";
let database: DatabaseSync;
let pages: number;

beforeEach(() => {
  pages = 0;
  database = new DatabaseSync(":memory:");
  setTestHost({
    database: () => database,
    google: { getAccessToken: () => Effect.succeed("token") },

    log: vi.fn(),
    broadcast: vi.fn(),
  } as unknown as Platform);
  mockHttp(async (input: string) => {
    const url = new URL(input);
    if (!url.pathname.endsWith("/drafts")) return new Response("{}");
    pages++;
    return new Response(
      JSON.stringify({
        drafts: [
          {
            id: "d" + pages,
            message: { id: "m" + pages, threadId: pages === 1 ? "shared" : "other" },
          },
        ],
        nextPageToken: pages < 6 ? String(pages) : undefined,
      }),
    );
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  database.close();
});

it("retains unseen local draft rows if five short pages leave a continuation token", async () => {
  await Effect.runPromise(store.setSyncState(account, { historyId: "1" }));
  await Effect.runPromise(
    store.upsertMessages(account, [
      mapMessageSummary({ id: "old", threadId: "shared", labelIds: ["DRAFT"] }),
    ]),
  );
  await Effect.runPromise(
    syncGmail(account, {
      update: vi.fn(),
      assertActive: vi.fn(),
      bumpRevision: vi.fn(),
      newMail: () => Effect.void,
    }),
  );
  expect(pages).toBe(5);
  expect(await Effect.runPromise(store.getMessageIdsForLabel(account, "DRAFT"))).toEqual(["old"]);
});

it("finds the exact draft beyond the background sync limit without guessing a sibling", async () => {
  expect(await Effect.runPromise(findDraftIdByMessageId(account, "m1"))).toBe("d1");
  pages = 0;
  expect(await Effect.runPromise(findDraftIdByMessageId(account, "m6"))).toBe("d6");
  pages = 0;
  expect(await Effect.runPromise(findDraftIdByMessageId(account, "old"))).toBeNull();
});
