import { MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { mailApi } from "./api.ts";
import { labelWrites } from "./labels.ts";
import { watchMailboxCache } from "./mailbox-cache.ts";
import { queryKeys } from "./query-keys.ts";
import { messageQuery, prefetchMessage } from "./reading.ts";
import { searchMailboxes } from "./search-profile.ts";
import type { MailAccount, MessageDetail } from "./types.ts";

const account = (username: string): MailAccount => ({
  id: "a",
  email: "shared@example.test",
  name: "Shared",
  provider: "imap",
  aliasMailboxes: [{ address: "Alias@example.test" }],
  imap: {
    username,
    imap: { host: "in.example.test", port: 993, security: "tls" },
    smtp: { host: "out.example.test", port: 587, security: "starttls" },
  },
});
const other = { id: "b", email: "b@example.test", name: "Other" };
const accounts = queryKeys.accounts();
const detail = queryKeys.message("a", "m");
const rules = (accountId: string) => [{ accountId, allOf: ["INBOX"], noneOf: [] }];

function setup() {
  const client = new QueryClient();
  client.setQueryData(accounts, [account("original"), other]);
  const stop = watchMailboxCache(client);
  return { client, stop };
}

afterEach(() => vi.restoreAllMocks());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { resolve, promise };
}

it("clears every affected view, including aliases and combined results, without evicting other mailboxes", () => {
  const { client, stop } = setup();
  const affected = [
    detail,
    queryKeys.thread("a", "t", "alias"),
    queryKeys.messages("a", "DRAFT"),
    queryKeys.aliasLabels("a", "alias"),
    queryKeys.search("a", "search"),
    queryKeys.search("alias@example.test", "search"),
    ["gmail:senderAvatar", "alias@example.test", "sender@example.test"],
    queryKeys.combinedMessages([...rules("b"), ...rules("a")]),
    queryKeys.combinedCounts(rules("a")),
    ["gmail-search", "local", "text", ["a", "b"]],
    ["gmail:inlineImages", "a", "m"],
    ["gmail:draftId", "a", "m"],
  ];
  const untouched = [
    queryKeys.message("b", "m"),
    queryKeys.combinedMessages(rules("b")),
    ["gmail-search", "local", "text", ["b"]],
    ["calendar", "a"],
  ];
  for (const key of [...affected, ...untouched]) client.setQueryData(key, "private");
  client.setQueryData(accounts, [{ ...account("original"), name: "Edited" }, other]);
  for (const key of affected) expect(client.getQueryData(key)).toBe("private");
  client.setQueryData(accounts, [account("replacement"), other]);
  for (const key of affected) expect(client.getQueryData(key)).toBeUndefined();
  for (const key of untouched) expect(client.getQueryData(key)).toBe("private");
  expect(searchMailboxes([account("original")])).not.toEqual(
    searchMailboxes([account("replacement")]),
  );
  stop();
});

it("cannot refill a cold hover cache after replacing the IMAP login", async () => {
  const { client, stop } = setup();
  const preview = deferred<MessageDetail>();
  vi.spyOn(mailApi, "getMessage").mockReturnValueOnce(preview.promise);
  const pending = prefetchMessage(client, "a", "m");
  client.setQueryData(accounts, [account("replacement"), other]);
  preview.resolve({ id: "m", bodyText: "old preview" } as MessageDetail);
  await pending;
  expect(client.getQueryData(detail)).toBeUndefined();
  stop();
});

it("drops a pending reader response, clears the active view and fetches the new mailbox", async () => {
  const { client, stop } = setup();
  const pending = deferred<MessageDetail>();
  const replacement = { id: "m", bodyText: "current" } as MessageDetail;
  vi.spyOn(mailApi, "getMessage")
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(replacement);
  client.setQueryData(detail, { id: "m", bodyText: "old" }, { updatedAt: 1 });
  const reader = new QueryObserver(client, messageQuery("a", "m"));
  const refreshed = deferred<void>();
  const close = reader.subscribe((result) => {
    if (result.isSuccess && !result.isFetching) refreshed.resolve();
  });
  expect(reader.getCurrentResult().data?.bodyText).toBe("old");
  client.setQueryData(accounts, [account("replacement"), other]);
  expect(reader.getCurrentResult().data).toBeUndefined();
  pending.resolve({ id: "m", bodyText: "late" } as MessageDetail);
  await refreshed.promise;
  expect(reader.getCurrentResult().data).toEqual(replacement);
  close();
  stop();
});

it("does not commit an older mailbox's label over a reused label ID", async () => {
  const { client, stop } = setup();
  const key = queryKeys.labels("a");
  const original = { id: "l", name: "Private", type: "user" as const };
  const replacement = { ...original, name: "New" };
  client.setQueryData(key, [original]);
  const ready = deferred<void>();
  const deleted = deferred<{ ok: boolean }>();
  vi.spyOn(mailApi, "deleteLabel").mockImplementation(() => {
    ready.resolve();
    return deleted.promise;
  });
  const pending = new MutationObserver(client, labelWrites.delete).mutate({
    accountId: "a",
    labelId: "l",
  });
  await ready.promise;
  client.setQueryData(accounts, [account("replacement"), other]);
  client.setQueryData(key, [replacement]);
  deleted.resolve({ ok: true });
  await pending;
  expect(client.getQueryData(key)).toEqual([replacement]);
  stop();
});
