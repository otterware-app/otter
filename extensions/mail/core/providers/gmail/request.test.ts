import { CurrentLane } from "@otter/runtime/connections/requests";
import { readSent, readSendAsList } from "./answers.ts";
import { getProfile } from "./history.ts";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { GMAIL_ACCESS_MISSING_MESSAGE } from "@otter/runtime/identity/google";
import { setPlatform, type Platform } from "@otter/runtime/platform";
import { gate } from "@otter/runtime/testing";
import { stopMailActivity } from "../../activity.ts";
import { closeMailbox, mailboxSession } from "@otter/runtime/connections/session";
import { DraftChanged, SendUncertain } from "../provider.ts";
import { createLabel, listLabelNames, listLabels } from "./labels.ts";
import { fetchMetadataForIds, getMessage } from "./messages.ts";
import { gmailProvider } from "./index.ts";
import { takeQuota, spentLastMinute } from "./quota.ts";
import { askGmail } from "./request.ts";

const id = "me@example.test";
const request = vi.fn<typeof fetch>();
const token = vi.fn(async (_id: string, options?: { forceRefresh?: boolean }) =>
  options?.forceRefresh ? "new" : "token",
);
function host(bypassQuota = false) {
  setPlatform({
    google: { getAccessToken: token, bypassGmailQuota: () => bypassQuota },

    log: vi.fn(),
  } as unknown as Platform);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  request.mockReset().mockRejectedValue(new Error("Unexpected request"));
  token.mockClear();
  vi.stubGlobal("fetch", request);
  host();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("aborts a background Gmail fetch without closing the connection", async () => {
  host();
  const started = gate(),
    aborted = vi.fn();
  const connection = mailboxSession(id);
  request.mockImplementationOnce(async (_url, init) => {
    started.resolve();
    return new Promise((_resolve, reject) =>
      init!.signal!.addEventListener("abort", () => {
        aborted();
        reject(init!.signal!.reason);
      }),
    );
  });
  const reading = Effect.runPromise(
    getMessage(id, "old").pipe(Effect.provideService(CurrentLane, "sync")),
  );
  await started.promise;
  const rejected = expect(reading).rejects.toThrow();
  await Effect.runPromise(stopMailActivity(id));
  await rejected;
  expect(aborted).toHaveBeenCalledOnce();
  expect(connection.current()).toBe(true);
});

it("does not charge a replacement backend for an old quota waiter", async () => {
  await Effect.runPromise(takeQuota(id, 600));
  const old = Effect.runPromise(getMessage(id, "old")).catch((error: unknown) => error);
  host();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await old).toBeInstanceOf(Error);
  expect(token).not.toHaveBeenCalled();
  expect(spentLastMinute(id)).toBe(0);
});

it("stops a delayed retry before asking for the reconnected mailbox's token", async () => {
  request.mockResolvedValueOnce(new Response("", { status: 429 }));
  const old = Effect.runPromise(getMessage(id, "old")).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(0);
  await Effect.runPromise(closeMailbox(id));
  expect(vi.getTimerCount()).toBe(0);
  expect(await old).toBeInstanceOf(Error);
  expect(token).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledOnce();
});

it("closes a quota wait without making shutdown wait for a refill", async () => {
  await Effect.runPromise(takeQuota(id, 600));
  const result = Effect.runPromise(getMessage(id, "old")).catch((error: unknown) => error);
  expect(vi.getTimerCount()).toBe(1);
  await Effect.runPromise(closeMailbox(id));
  expect(vi.getTimerCount()).toBe(0);
  expect(await result).toBeInstanceOf(Error);
  expect(token).not.toHaveBeenCalled();
});

it("aborts pending HTTP reads and releases their timer when a mailbox closes", async () => {
  const started = gate();
  request.mockImplementationOnce(
    async (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        started.resolve();
      }),
  );
  const read = Effect.runPromise(getMessage(id, "old")).catch((error: unknown) => error);
  await started.promise;
  await Effect.runPromise(closeMailbox(id));
  expect(await read).toBeInstanceOf(Error);
  expect(vi.getTimerCount()).toBe(0);
});

it("refreshes once per request and counts the second attempt against quota", async () => {
  request
    .mockResolvedValueOnce(new Response("", { status: 401 }))
    .mockResolvedValueOnce(new Response("", { status: 401 }));
  await expect(Effect.runPromise(getMessage(id, "one"))).rejects.toThrow("401");
  expect(token.mock.calls.filter(([, options]) => options?.forceRefresh)).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(2);
  expect(spentLastMinute(id)).toBe(100);
});

it("releases the HTTP deadline before waiting to retry and prices each attempt", async () => {
  request
    .mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "2" } }))
    .mockResolvedValueOnce(new Response('{"id":"one","threadId":"t"}'));
  const opening = Effect.runPromise(getMessage(id, "one"));
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(1_999);
  expect(request).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect((await opening).id).toBe("one");
  expect(vi.getTimerCount()).toBe(0);
  expect(spentLastMinute(id)).toBe(100);
});

const refusedLabels = () =>
  Response.json(
    { error: { message: "Precondition check failed.", status: "FAILED_PRECONDITION" } },
    { status: 400 },
  );

it("retries the sync label list without async context, then reads the returned labels", async () => {
  request
    .mockResolvedValueOnce(refusedLabels())
    .mockResolvedValueOnce(
      Response.json({ labels: [{ id: "INBOX", name: "INBOX", type: "system" }] }),
    )
    .mockResolvedValueOnce(Response.json({ messagesUnread: 3 }));
  const labels = Effect.runPromise(
    listLabels(id).pipe(Effect.provideService(CurrentLane, "sync")),
  ).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(999);
  expect(request).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(await labels).toMatchObject([{ id: "INBOX", unread: 3 }]);
  expect(request.mock.calls.map(([url]) => new URL(String(url)).pathname.split("/me/")[1])).toEqual(
    ["labels", "labels", "labels/INBOX"],
  );
});

it("propagates a persistent label list refusal instead of returning an empty list", async () => {
  request.mockImplementation(async () =>
    Response.json({ error: { message: "Precondition check failed." } }, { status: 400 }),
  );
  const failed = expect(
    Effect.runPromise(listLabelNames(id).pipe(Effect.provideService(CurrentLane, "sync"))),
  ).rejects.toThrow("Precondition check failed.");
  await vi.runAllTimersAsync();
  await failed;
  expect(request).toHaveBeenCalledTimes(4);
});

it("cancels the label list retry when Mail stops without closing the connection", async () => {
  request.mockResolvedValueOnce(refusedLabels());
  const connection = mailboxSession(id);
  const failed = expect(
    Effect.runPromise(listLabelNames(id).pipe(Effect.provideService(CurrentLane, "sync"))),
  ).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  await Effect.runPromise(stopMailActivity(id));
  await failed;
  expect(vi.getTimerCount()).toBe(0);
  expect(connection.current()).toBe(true);
  expect(request).toHaveBeenCalledOnce();
});

it("leaves other bad requests, foreground reads and label creation alone", async () => {
  request.mockResolvedValueOnce(
    Response.json({ error: { message: "Bad request" } }, { status: 400 }),
  );
  await expect(
    Effect.runPromise(listLabelNames(id).pipe(Effect.provideService(CurrentLane, "sync"))),
  ).rejects.toThrow("Bad request");
  request.mockImplementation(async () => refusedLabels());
  await expect(Effect.runPromise(listLabelNames(id))).rejects.toThrow("400");
  host();
  await expect(
    Effect.runPromise(createLabel(id, "Travel").pipe(Effect.provideService(CurrentLane, "sync"))),
  ).rejects.toThrow("400");
  expect(request).toHaveBeenCalledTimes(3);
});

it("never retries a background create after the server may have applied it", async () => {
  host();
  request
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockResolvedValueOnce(new Response('{"id":"duplicate","name":"Travel"}'));
  const result = Effect.runPromise(
    createLabel(id, "Travel").pipe(Effect.provideService(CurrentLane, "sync")),
  ).catch((error: unknown) => error);
  await vi.runAllTimersAsync();
  expect(await result).toBeInstanceOf(Error);
  expect(request).toHaveBeenCalledOnce();
});

it("does not issue a draft deletion when the preflight could not read its revision", async () => {
  request.mockResolvedValueOnce(new Response("", { status: 503 }));
  await expect(Effect.runPromise(gmailProvider.deleteDraft(id, "old"))).rejects.toThrow("503");
  expect(request).toHaveBeenCalledOnce();
});

it("keeps a newer Gmail draft when the final lookup returns another message", async () => {
  request.mockResolvedValueOnce(new Response('{"message":{"id":"newer"}}'));
  await expect(
    Effect.runPromise(gmailProvider.deleteDraft(id, "draft", "old")),
  ).rejects.toBeInstanceOf(DraftChanged);
  expect(request).toHaveBeenCalledOnce();
});

it("retains requested message order through out-of-order replies and a purged message", async () => {
  const started = gate(),
    release = gate();
  request.mockImplementation(async (input) => {
    const key = new URL(String(input)).pathname.split("/").at(-1);
    if (key === "first") await release.promise;
    if (key === "purged") return new Response(null, { status: 404 });
    if (key === "last") started.resolve();
    return new Response(JSON.stringify({ id: key, threadId: key }));
  });
  const result = Effect.runPromise(fetchMetadataForIds(id, ["first", "purged", "last"]));
  await started.promise;
  release.resolve();
  expect((await result).map((row) => row.id)).toEqual(["first", "last"]);
});

it("does not empty a folder using a listing with a repeated continuation token", async () => {
  const page = JSON.stringify({ messages: [{ id: "mail" }], nextPageToken: "same" });
  request
    .mockResolvedValueOnce(new Response(page))
    .mockResolvedValueOnce(new Response(page))
    .mockResolvedValueOnce(new Response("{}"))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(Effect.runPromise(gmailProvider.emptyFolder(id, "TRASH", []))).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});

const submit = (background = false) =>
  Effect.runPromise(
    askGmail(readSent, id, "/messages/send", { method: "POST", body: { raw: "mail" } }).pipe(
      Effect.provideService(CurrentLane, background ? "sync" : undefined),
    ),
  ).catch((error: unknown) => error);

it.each([
  ["no answer", () => Promise.reject(new TypeError("fetch failed"))],
  ["a 408", async () => new Response("", { status: 408 })],
  ["a 503", async () => new Response("", { status: 503 })],
  ["an unreadable acceptance", async () => new Response("{", { status: 200 })],
  ["a stalled acceptance", async () => new Response(new ReadableStream())],
])("calls a send uncertain after %s, and never sends it again", async (_answer, respond) => {
  for (const background of [false, true]) {
    host();
    request.mockReset().mockImplementation(respond);
    const sending = submit(background);
    await vi.runAllTimersAsync();
    expect(await sending).toBeInstanceOf(SendUncertain);
    expect(request).toHaveBeenCalledOnce();
  }
});

it("reports a refused send as refused, and sends again only after a sign-in or rate refusal", async () => {
  host(true);
  request.mockResolvedValueOnce(new Response("", { status: 400 }));
  expect(await submit()).toMatchObject({ status: 400 });
  expect(request).toHaveBeenCalledOnce();

  request
    .mockResolvedValueOnce(new Response("", { status: 401 }))
    .mockResolvedValueOnce(new Response("", { status: 429 }))
    .mockResolvedValueOnce(new Response('{"id":"sent"}'));
  const sending = submit();
  await vi.runAllTimersAsync();
  expect(await sending).toEqual({ id: "sent" });
  expect(request).toHaveBeenCalledTimes(4);
});

it("never starts a send once its mailbox has closed, however late in signing in", async () => {
  host(true);
  for (let turns = 0; turns < 12; turns++) {
    const mailbox = mailboxSession(id);
    const openWhenSent: boolean[] = [];
    request.mockReset().mockImplementation(async () => {
      openWhenSent.push(mailbox.current());
      return new Response("{}");
    });
    token.mockImplementationOnce(async () => {
      void (async () => {
        for (let turn = 0; turn < turns; turn++) await Promise.resolve();
        Effect.runPromise(closeMailbox(id));
      })();
      return "token";
    });
    const sending = Effect.runPromise(
      askGmail(readSent, id, "/messages/send", { method: "POST", body: {} }),
    ).catch(() => {});
    await vi.runAllTimersAsync();
    await sending;
    expect(openWhenSent).not.toContain(false);
  }
});

it("confirms a send that was in flight when its mailbox closed", async () => {
  const started = gate(),
    release = gate();
  request.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return new Response('{"id":"sent"}');
  });
  const sending = submit();
  await started.promise;
  const closed = Effect.runPromise(closeMailbox(id));
  release.resolve();
  expect(await sending).toEqual({ id: "sent" });
  await closed;
});

it("retries a background read three times, waiting longer each time", async () => {
  host();
  request.mockImplementation(async () => new Response("", { status: 503 }));
  const reading = Effect.runPromise(
    getProfile(id).pipe(Effect.provideService(CurrentLane, "sync")),
  ).catch((error: unknown) => error);
  for (const [wait, attempts] of [
    [0, 1],
    [1_000, 2],
    [2_000, 3],
    [4_000, 4],
    [60_000, 4],
  ] as const) {
    await vi.advanceTimersByTimeAsync(wait);
    expect(request).toHaveBeenCalledTimes(attempts);
  }
  expect(await reading).toMatchObject({ status: 503 });
});

it("asks for Gmail access when the grant lacks it, except for the optional settings", async () => {
  request.mockImplementation(
    async () => new Response("ACCESS_TOKEN_SCOPE_INSUFFICIENT", { status: 403 }),
  );
  await expect(Effect.runPromise(getProfile(id))).rejects.toThrow(GMAIL_ACCESS_MISSING_MESSAGE);
  await expect(
    Effect.runPromise(askGmail(readSendAsList, id, "/settings/sendAs")),
  ).rejects.toMatchObject({ status: 403 });
});
