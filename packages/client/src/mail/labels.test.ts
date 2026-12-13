import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { mailApi } from "./api.ts";
import { isAssignableLabel } from "./label-tree.ts";
import { labelWrites } from "./labels.ts";
import { previewChange } from "./optimistic-changes.ts";
import { queryKeys } from "./query-keys.ts";
import type { MailLabel, MessageSummary } from "./types.ts";

vi.mock("./api.ts", () => ({
  mailApi: { createLabel: vi.fn(), updateLabel: vi.fn(), deleteLabel: vi.fn() },
}));

beforeEach(() => vi.resetAllMocks());

const key = queryKeys.labels("a");
const alias = queryKeys.aliasLabels("a", "alias@example.test");
const other = queryKeys.labels("b");
const counts = queryKeys.combinedCounts([{ accountId: "a", allOf: ["INBOX"], noneOf: [] }]);
const parent: MailLabel = { id: "p", name: "Team", type: "user", unread: 2, total: 4 };
const child: MailLabel = { id: "c", name: "Team/Work", type: "user" };
const color = { backgroundColor: "#111111", textColor: "#ffffff" };

function setup() {
  const client = new QueryClient();
  for (const target of [key, alias, other]) client.setQueryData(target, [parent, child]);
  client.setQueryData(counts, { total: 4, unread: 2 });
  const labels = () => client.getQueryData<MailLabel[]>(key)!;
  return { client, labels };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function update(
  client: QueryClient,
  patch: Omit<Parameters<typeof mailApi.updateLabel>[0], "accountId">,
) {
  const started = deferred<void>();
  const response = deferred<{ ok: boolean }>();
  vi.mocked(mailApi.updateLabel).mockImplementationOnce(() => {
    started.resolve();
    return response.promise;
  });
  const observer = new MutationObserver(client, labelWrites.update);
  const write = observer.mutate({ accountId: "a", ...patch });
  await started.promise;
  const edit = observer.getCurrentResult().context!;
  return {
    ...edit,
    accept: async () => {
      response.resolve({ ok: true });
      await write;
    },
    fail: async () => {
      response.reject(new Error("rejected"));
      await expect(write).rejects.toThrow("rejected");
    },
  };
}

describe("optimistic label edits", () => {
  it("preserves a concurrent read and recolor when a nested rename fails", async () => {
    const { client, labels } = setup();
    const rename = await update(client, { labelId: "p", name: "Renamed" });
    const recolor = await update(client, { labelId: "p", color });
    expect(rename.select(labels())).toMatchObject([
      { name: "Renamed", color },
      { name: "Renamed/Work" },
    ]);
    const message = {
      accountId: "a",
      id: "m",
      threadId: "t",
      labelIds: ["p", "UNREAD"],
      date: 1,
      fromEmail: "a@example.test",
      fromName: "A",
      to: "b@example.test",
      subject: "Hello",
      snippet: "",
      unread: true,
      starred: false,
      hasAttachments: false,
    } satisfies MessageSummary;
    client.setQueryData(queryKeys.thread("a", "t"), [message]);
    previewChange(client, {
      action: "labels",
      accountId: "a",
      threadId: "t",
      removeLabelIds: ["UNREAD"],
    });
    await rename.fail();
    expect(recolor.select(labels())).toMatchObject([
      { name: "Team", color, unread: 1, total: 4 },
      { name: "Team/Work" },
    ]);
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    await recolor.accept();
    expect(labels()).toEqual([{ ...parent, unread: 1, color }, child]);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(client.getQueryState(alias)?.isInvalidated).toBe(true);
    expect(client.getQueryState(other)?.isInvalidated).toBe(false);
    expect(client.getQueryState(counts)?.isInvalidated).toBe(false);
  });

  it("honors the newest rename when successes arrive out of order", async () => {
    const { client, labels } = setup();
    const first = await update(client, { labelId: "p", name: "First" });
    const second = await update(client, { labelId: "p", name: "Last" });
    await second.accept();
    expect(first.select(labels()).map((label) => label.name)).toEqual(["Last", "Last/Work"]);
    await first.accept();
    expect(labels().map((label) => label.name)).toEqual(["Last", "Last/Work"]);
  });

  it("lets a later sync replace an accepted rename while another edit is waiting", async () => {
    const { client, labels } = setup();
    const rename = await update(client, { labelId: "p", name: "Published" });
    const recolor = await update(client, { labelId: "p", color });
    await rename.accept();
    const remote = [
      { ...parent, name: "Changed on another device" },
      { ...child, name: "Changed on another device/Work" },
    ];
    client.setQueryData(key, remote);
    expect(recolor.select(labels())[0]).toMatchObject({ name: "Changed on another device", color });
    await recolor.fail();
    expect(labels()).toEqual(remote);
  });

  it("drops both failed previews without losing a newer sync", async () => {
    const { client, labels } = setup();
    const first = await update(client, { labelId: "p", name: "First" });
    const second = await update(client, { labelId: "p", name: "Last" });
    const sync = [
      { ...parent, name: "Remote", total: 11 },
      { ...child, name: "Remote/Work" },
    ];
    client.setQueryData(key, sync);
    await first.fail();
    expect(second.select(labels())).toMatchObject([
      { name: "Last", total: 11 },
      { name: "Last/Work" },
    ]);
    await second.fail();
    expect(labels()).toEqual(sync);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("never revives a removed query or edits its replacement, even with reused ids", async () => {
    const { client, labels } = setup();
    const old = await update(client, { labelId: "p", name: "Old" });
    client.removeQueries({ queryKey: key });
    const replacement = [{ ...parent, name: "Replacement" }];
    client.setQueryData(key, replacement);
    const fresh = await update(client, { labelId: "p", name: "New" });
    expect(old.select(labels())).toEqual(replacement);
    await old.accept();
    expect(labels()).toEqual(replacement);
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    expect(fresh.select(labels())[0]?.name).toBe("New");
    client.clear();
    await fresh.accept();
    expect(client.getQueryState(key)).toBeUndefined();
  });

  it("keeps a successful creation and changed counts when a concurrent deletion fails", async () => {
    const { client, labels } = setup();
    const started = deferred<void>();
    const deleted = deferred<{ ok: boolean }>();
    vi.mocked(mailApi.deleteLabel).mockImplementationOnce(() => {
      started.resolve();
      return deleted.promise;
    });
    const remove = new MutationObserver(client, labelWrites.delete);
    const write = remove.mutate({ accountId: "a", labelId: "p" });
    await started.promise;
    const pending = remove.getCurrentResult().context!;
    expect(pending.select(labels())).toEqual([child]);
    const newLabel: MailLabel = { id: "new", name: "Project", type: "user" };
    const create = new MutationObserver(client, labelWrites.create);
    vi.mocked(mailApi.createLabel).mockImplementationOnce(async () => {
      expect(isAssignableLabel(pending.select(labels()).at(-1)!)).toBe(false);
      return newLabel;
    });
    await create.mutate({ accountId: "a", name: "Project" });
    expect(pending.select(labels())).toEqual([child, newLabel]);
    client.setQueryData(key, [{ ...parent, unread: 4 }, child]);
    deleted.reject(new Error("offline"));
    await expect(write).rejects.toThrow("offline");
    expect(labels()).toEqual([{ ...parent, unread: 4 }, child, newLabel]);
    expect(client.getQueryState(counts)?.isInvalidated).toBe(true);
  });

  it("cancels a stale refresh on commit without rolling back a later count update", async () => {
    const { client, labels } = setup();
    const rename = await update(client, { labelId: "p", name: "Published" });
    const old = deferred<MailLabel[]>();
    const fetch = client.fetchQuery({ queryKey: key, queryFn: () => old.promise });
    const result = Promise.allSettled([fetch]);
    client.setQueryData(key, [{ ...parent, unread: 1 }, child]);
    await rename.accept();
    old.resolve([parent, child]);
    await result;
    expect(labels()).toMatchObject([{ name: "Published", unread: 1 }, { name: "Published/Work" }]);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("coalesces overlapping deletion refreshes and leaves another client alone", async () => {
    const { client, labels } = setup();
    const secondWindow = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const first = deferred<{ ok: boolean }>();
    vi.mocked(mailApi.deleteLabel)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ ok: true });
    const observer = new MutationObserver(client, labelWrites.delete);
    const one = observer.mutate({ accountId: "a", labelId: "p" });
    const two = observer.mutate({ accountId: "a", labelId: "c" });
    await two;
    expect(invalidate).not.toHaveBeenCalled();
    first.resolve({ ok: true });
    await one;
    expect(labels()).toEqual([]);
    expect(invalidate.mock.calls).toEqual([
      [{ queryKey: key }],
      [{ queryKey: ["gmail:combinedCounts"] }],
    ]);
    expect(secondWindow.labels()).toEqual([parent, child]);
    expect(secondWindow.client.getQueryState(key)?.isInvalidated).toBe(false);
  });

  it("keeps the first label load alive when an edit succeeds before another settles", async () => {
    const client = new QueryClient();
    const initial = deferred<MailLabel[]>();
    const load = client.fetchQuery({ queryKey: key, queryFn: () => initial.promise });
    const result = Promise.allSettled([load]);
    const rename = await update(client, { labelId: "p", name: "Published" });
    const recolor = await update(client, { labelId: "p", color });
    await rename.accept();
    initial.resolve([parent, child]);
    expect((await result)[0].status).toBe("fulfilled");
    expect(recolor.select(client.getQueryData<MailLabel[]>(key)!)).toMatchObject([
      { name: "Published", color },
      { name: "Published/Work" },
    ]);
    await recolor.fail();
    expect(client.getQueryData(key)).toMatchObject([
      { name: "Published" },
      { name: "Published/Work" },
    ]);
  });

  it("never leaves a temporary label behind after a failed cold creation", async () => {
    const client = new QueryClient();
    vi.mocked(mailApi.createLabel).mockRejectedValueOnce(new Error("offline"));
    const create = new MutationObserver(client, labelWrites.create);
    await expect(create.mutate({ accountId: "a", name: "Cold" })).rejects.toThrow("offline");
    expect(client.getQueryData(key)).toBeUndefined();
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });
});
