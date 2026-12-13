import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { setPlatform, type Platform } from "@otter/runtime/platform";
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
  setPlatform({
    database: () => database,
    google: { getAccessToken: async () => "token" },
    asyncContext: () => ({ get: () => undefined }),
    log: vi.fn(),
    broadcast: vi.fn(),
  } as unknown as Platform);
  vi.stubGlobal("fetch", async (input: string) => {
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
        nextPageToken: String(pages),
      }),
    );
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  database.close();
});

it("retains unseen local draft rows if five short pages leave a continuation token", async () => {
  store.setSyncState(account, { historyId: "1" });
  store.upsertMessages(account, [
    mapMessageSummary({ id: "old", threadId: "shared", labelIds: ["DRAFT"] }),
  ]);
  await syncGmail(account, {
    update: vi.fn(),
    assertActive: vi.fn(),
    bumpRevision: vi.fn(),
    newMail: async () => {},
  });
  expect(pages).toBe(5);
  expect(store.getMessageIdsForLabel(account, "DRAFT")).toEqual(["old"]);
});

it("uses exact ids but cannot infer a unique draft from a partial thread listing", async () => {
  expect(await findDraftIdByMessageId(account, "m1")).toBe("d1");
  pages = 0;
  expect(await findDraftIdByMessageId(account, "old", "shared")).toBeNull();
});
