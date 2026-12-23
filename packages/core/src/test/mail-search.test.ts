import { mailProvider } from "./mail-provider.ts";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { MessageSummary } from "@otter/contracts/mail-model";
import type { Platform, SqlDatabase } from "@otter/runtime/platform";

const providers = vi.hoisted(() => new Map<string, { search?: () => Promise<unknown> }>());
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: (id: string) => mailProvider(providers.get(id) ?? {}),
}));
vi.mock("@otter/extension-mail/core/accounts/alias-mailboxes", () => ({
  resolveMailbox: (accountId: string) => Effect.succeed({ accountId }),
}));

let db: DatabaseSync;
let store: typeof import("@otter/extension-mail/core/storage/mail-store");
let search: typeof import("@otter/extension-mail/core/operations/search").searchOperations.search;
const id = "me@example.test";

beforeEach(async () => {
  vi.resetModules();
  providers.clear();
  db = new DatabaseSync(":memory:");
  const { setTestHost } = await import("@otter/runtime/test-host");
  setTestHost({
    database: () => db as unknown as SqlDatabase,
    broadcast: () => {},
    log: () => {},
  } as unknown as Platform);
  store = await import("@otter/extension-mail/core/storage/mail-store");
  search = (await import("@otter/extension-mail/core/operations/search")).searchOperations.search;
});

afterEach(() => db.close());

async function seed(count: number, keep: (n: number) => boolean) {
  await Effect.runPromise(
    store.upsertMessages(
      id,
      Array.from({ length: count }, (_, n): MessageSummary => ({
        id: String(n),
        threadId: String(n),
        subject: "Meeting",
        date: 10000 - n,
        fromName: "Team",
        fromEmail: keep(n) ? "team@example.test" : "skip@example.test",
        to: id,
        snippet: "",
        labelIds: ["INBOX"],
        unread: !keep(n),
        starred: false,
        hasAttachments: false,
      })),
    ),
  );
}

it("advances past discarded candidates without repeating or skipping matches", async () => {
  await seed(207, (n) => n % 2 === 0);
  const input = { q: "in:inbox -from:skip@example.test", accountIds: [id] };
  const page = await Effect.runPromise(search(input));
  const next = await Effect.runPromise(search({ ...input, cursors: page.cursors }));
  const last = await Effect.runPromise(search({ ...input, cursors: next.cursors }));
  expect([page, next, last].map((p) => p.messages.length)).toEqual([50, 50, 4]);
  expect(last.cursors).toBeUndefined();
  expect([...page.messages, ...next.messages, ...last.messages].map((row) => row.id)).toEqual(
    Array.from({ length: 104 }, (_, n) => String(n * 2)),
  );
});

it("scans beyond a whole batch of non-matches for a local operator", async () => {
  await seed(606, (n) => n > 600);
  const page = await Effect.runPromise(search({ q: "is:read", accountIds: [id] }));
  expect(page.messages.map((row) => row.id)).toEqual(["601", "602", "603", "604", "605"]);
  expect(page.cursors).toBeUndefined();
});

it("uses the cache on network loss and surfaces provider refusals", async () => {
  await seed(1, () => true);
  const searchRemote = vi
    .fn()
    .mockRejectedValueOnce(new Error("network unavailable"))
    .mockRejectedValueOnce(new Error("Mailbox access refused"));
  providers.set(id, { search: searchRemote });
  const input = { q: "meeting", accountIds: [id] };
  const page = await Effect.runPromise(search(input));
  expect(page.offline).toBe(true);
  expect(page.messages.map((row) => row.id)).toEqual(["0"]);
  await expect(Effect.runPromise(search(input))).rejects.toThrow("Mailbox access refused");
});

it("keeps successful mailboxes when another fails and only visits each once", async () => {
  await seed(2, () => true);
  const offline = vi.fn().mockRejectedValue(new Error("network unavailable"));
  providers.set("other", { search: offline });
  const page = await Effect.runPromise(
    search({ q: "in:inbox", accountIds: [id, "other", id, "other"] }),
  );
  expect(page.failed).toEqual(["other"]);
  expect(page.messages).toHaveLength(2);
  expect(offline).toHaveBeenCalledOnce();
});
