import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Env } from "./env.ts";
import type { MailCursor } from "./incoming.ts";
import { NotificationFailure, type Connection } from "./notification-connections.ts";
import { gmailCheck, outlookCheck } from "./notification-providers.ts";

vi.mock("cloudflare:sockets", () => ({ connect: vi.fn() }));
vi.mock("@sentry/cloudflare", () => ({
  startSpan: (_: unknown, run: () => unknown) => run(),
  captureException: vi.fn(),
}));
vi.mock("./outlook.ts", () => ({
  notificationUrl: () => "https://relay.test/push/outlook",
  clientState: () => Effect.succeed("state"),
}));
vi.mock("./notification-connections.ts", async (original) => ({
  ...(await original<typeof import("./notification-connections.ts")>()),
  accessToken: () => Effect.succeed("fake-access"),
}));

const NOW = Date.parse("2026-01-10T00:00:00.000Z");
const LATER = NOW + 7 * 86_400_000;
const row = { user_id: "owner", email: "mail@example.com", provider: "gmail" } as Connection;
const env = { PUSH_TOPIC: "topic" } as Env;

let requests: { call: string; query: Record<string, string>; body?: unknown }[];

beforeEach(() => {
  requests = [];
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Reply = object | number;

function answer(reply: (call: string, query: Record<string, string>) => Reply) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace(/^\/(gmail\/v1\/users\/me|v1\.0)/, "");
    const call = `${init.method ?? "GET"} ${path}`;
    const query = Object.fromEntries(searchParams);
    requests.push({ call, query, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const result = reply(call, query);
    return typeof result === "number"
      ? new Response("{}", { status: result })
      : Response.json(result);
  });
}
const calls = () => requests.map(({ call }) => call);

describe("a Gmail check", () => {
  const cursor: MailCursor = { provider: "gmail", historyId: "100", watchedUntil: LATER };
  const added = (...ids: string[]) => ({ messagesAdded: ids.map((id) => ({ message: { id } })) });

  it("starts from now, watching, for a mailbox never checked", async () => {
    answer((call) =>
      call === "GET /profile" ? { historyId: 7 } : { historyId: "9", expiration: String(LATER) },
    );
    expect(await Effect.runPromise(gmailCheck(env, row))).toEqual({
      cursor: { provider: "gmail", historyId: "7", watchedUntil: LATER },
      messages: [],
    });
    expect(calls()).toEqual(["GET /profile", "POST /watch"]);
    expect(requests[1]!.body).toEqual({ topicName: "topic" });
  });

  it("starts over from another provider's cursor", async () => {
    answer((call) => (call === "GET /profile" ? { historyId: 7 } : { expiration: LATER }));
    const result = await Effect.runPromise(
      gmailCheck(env, row, { provider: "imap", watchedUntil: LATER }),
    );
    expect(result.cursor).toEqual({ provider: "gmail", historyId: "7", watchedUntil: LATER });
  });

  it("walks the history's pages, then reads each valid message once", async () => {
    const labels: Record<string, string[]> = {
      a1: ["UNREAD", "INBOX"],
      a2: ["UNREAD"],
      a3: ["INBOX"],
      a4: ["UNREAD", "SPAM"],
    };
    answer((call, { pageToken }) => {
      if (call === "GET /history")
        return pageToken
          ? {
              history: [added("a2", "a3"), {}, { messagesAdded: null }, added("a4", "a5")],
              historyId: "120",
            }
          : { history: [added("a1", "a2", "../x")], historyId: "110", nextPageToken: "next" };
      const id = call.split("/").at(-1)!;
      return labels[id] ? { id, labelIds: labels[id] } : 404;
    });
    expect(await Effect.runPromise(gmailCheck(env, row, cursor))).toEqual({
      cursor: { ...cursor, historyId: "120" },
      messages: [
        { messageId: "a1", inbox: true },
        { messageId: "a2", inbox: false },
      ],
      cleared: [],
    });
    expect(calls().slice(0, 2)).toEqual(["GET /history", "GET /history"]);
    expect(calls().slice(2).sort()).toEqual(
      ["a1", "a2", "a3", "a4", "a5"].map((id) => `GET /messages/${id}`),
    );
    expect(requests[1]!.query).toMatchObject({ startHistoryId: "100", pageToken: "next" });
  });

  it("starts from now when the history is too old to walk", async () => {
    answer((call) => (call === "GET /history" ? 404 : { historyId: 500 }));
    expect(await Effect.runPromise(gmailCheck(env, row, cursor, [{ id: "a", at: NOW }]))).toEqual({
      cursor: { ...cursor, historyId: "500" },
      messages: [],
    });
  });

  it("fails for now when there are more than five pages", async () => {
    answer(() => ({ historyId: "1", nextPageToken: "more" }));
    await expect(Effect.runPromise(gmailCheck(env, row, cursor))).rejects.toBeInstanceOf(
      NotificationFailure,
    );
    expect(calls()).toHaveLength(5);
  });

  it("clears alerts of mail no longer unread, asking after those a partial list leaves out", async () => {
    const alerted = ["kept", "read", "gone", "trashed", "unread"].map((id) => ({ id, at: NOW }));
    answer((call) => {
      if (call === "GET /history") return { historyId: "101" };
      if (call === "GET /messages") return { messages: [{ id: "kept" }], nextPageToken: "more" };
      if (call.endsWith("/gone")) return 404;
      if (call.endsWith("/trashed")) return { labelIds: ["UNREAD", "TRASH"] };
      return { labelIds: call.endsWith("/unread") ? ["UNREAD"] : [] };
    });
    const { cleared } = await Effect.runPromise(gmailCheck(env, row, cursor, alerted));
    expect(cleared!.sort()).toEqual(["gone", "read", "trashed"]);
    expect(requests[1]!.query).toMatchObject({ labelIds: "UNREAD" });
  });
});

describe("an Outlook check", () => {
  const since = "2026-01-09T00:00:00Z";
  const cursor: MailCursor = {
    provider: "outlook",
    since,
    seen: ["old"],
    subscriptionId: "sub",
    subscriptionChanges: "created,updated",
    watchedUntil: LATER,
  };
  const expirationDateTime = new Date(NOW + 70 * 3_600_000).toISOString();
  const watched = { ...cursor, watchedUntil: Date.parse(expirationDateTime) };
  const message = (id: string, more: object = {}) => ({
    id,
    parentFolderId: "inbox",
    isRead: false,
    isDraft: false,
    receivedDateTime: since,
    ...more,
  });
  const folder = (call: string) =>
    call.startsWith("GET /me/mailFolders/") && { id: call.split("/").at(-1)! };

  it("starts from now, subscribing, for a mailbox never checked", async () => {
    answer(() => ({ id: "made" }));
    expect(await Effect.runPromise(outlookCheck(env, row))).toEqual({
      cursor: {
        ...watched,
        since: new Date(NOW).toISOString(),
        seen: [],
        subscriptionId: "made",
      },
      messages: [],
    });
    expect(requests).toEqual([
      {
        call: "POST /subscriptions",
        query: {},
        body: {
          changeType: "created,updated",
          resource: "me/messages",
          notificationUrl: "https://relay.test/push/outlook",
          clientState: "state",
          expirationDateTime,
        },
      },
    ]);
  });

  it.each([
    ["renews a subscription", {}, () => ({ id: "sub" }), ["PATCH /subscriptions/sub"], "sub"],
    [
      "makes a subscription again once it lapsed",
      {},
      (call: string) => (call.startsWith("PATCH") ? 404 : { id: "made" }),
      ["PATCH /subscriptions/sub", "POST /subscriptions"],
      "made",
    ],
    [
      "replaces one that doesn't tell of reads, even if it can't be deleted",
      { subscriptionChanges: "created", watchedUntil: LATER },
      (call: string) => (call.startsWith("DELETE") ? 500 : { id: "made" }),
      ["DELETE /subscriptions/sub", "POST /subscriptions"],
      "made",
    ],
  ])("%s", async (_, was, reply, expected, subscriptionId) => {
    answer((call) => folder(call) || (call === "GET /me/messages" ? {} : reply(call)));
    const previous = { ...cursor, watchedUntil: NOW, ...was };
    const result = await Effect.runPromise(outlookCheck(env, row, previous));
    expect(calls().slice(0, expected.length)).toEqual(expected);
    expect(result.cursor).toEqual({ ...watched, subscriptionId });
  });

  it("walks the pages for new unread mail outside the folders that don't alert", async () => {
    const late = "2026-01-09T12:00:00Z";
    answer((call, query) => {
      if (folder(call)) return folder(call) as object;
      if (query.page) return { value: [message("b", { parentFolderId: "archive" }), message("a")] };
      return {
        value: [
          message("old", { receivedDateTime: late }),
          message("a"),
          message("read", { isRead: true }),
          message("draft", { isDraft: true }),
          message("junk", { parentFolderId: "junkemail" }),
        ],
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/messages?page=2",
      };
    });
    expect(await Effect.runPromise(outlookCheck(env, row, cursor))).toEqual({
      cursor: { ...cursor, since: late, seen: ["old", "a", "read", "draft", "junk", "b"] },
      messages: [
        { messageId: "a", inbox: true },
        { messageId: "b", inbox: false },
      ],
      cleared: [],
    });
  });

  it.each(["https://evil.test/v1.0/me/messages", "https://graph.microsoft.com/beta/me"])(
    "never sends the token to %s",
    async (next) => {
      answer((call) => folder(call) || { value: [], "@odata.nextLink": next });
      await expect(Effect.runPromise(outlookCheck(env, row, cursor))).rejects.toBeInstanceOf(
        NotificationFailure,
      );
      expect(calls().filter((call) => call === "GET /me/messages")).toHaveLength(1);
    },
  );

  it("fails for now when there are more than five pages", async () => {
    const next = "https://graph.microsoft.com/v1.0/me/messages?page=2";
    answer((call) => folder(call) || { value: [], "@odata.nextLink": next });
    await expect(Effect.runPromise(outlookCheck(env, row, cursor))).rejects.toBeInstanceOf(
      NotificationFailure,
    );
    expect(calls().filter((call) => call === "GET /me/messages")).toHaveLength(5);
  });

  it("clears alerts of mail no longer unread, asking after those a partial list leaves out", async () => {
    const alerted = ["kept", "junked", "gone", "unread"].map((id) => ({ id, at: NOW }));
    answer((call, query) => {
      if (folder(call)) return folder(call) as object;
      if (query.$orderby) return { value: [] };
      if (call === "GET /me/messages")
        return {
          value: [message("kept"), message("junked", { parentFolderId: "junkemail" })],
          "@odata.nextLink": "more",
        };
      const id = call.split("/").at(-1)!;
      if (id === "gone") return 404;
      return message(id, id === "junked" ? { parentFolderId: "junkemail" } : {});
    });
    const { cleared } = await Effect.runPromise(outlookCheck(env, row, cursor, alerted));
    expect(cleared!.sort()).toEqual(["gone", "junked"]);
  });
});
