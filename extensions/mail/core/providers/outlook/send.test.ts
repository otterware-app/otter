import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { toBase64 } from "@otter/shared/bytes";
import { UserError } from "@otter/runtime/logger";
import { gate } from "@otter/runtime/testing";
import { closeMailbox } from "@otter/runtime/connections/session";
import { SendUncertain } from "../provider.ts";
import { GraphError } from "@otter/runtime/connections/graph";
import { cancelScheduledSend, scheduleSend, send } from "./send.ts";

const graph = vi.hoisted(() => vi.fn());
vi.mock("../../storage/database.ts", () => ({ atomic: <A>(work: A) => work }));
vi.mock("@otter/runtime/connections/graph", async (original) => {
  const { answering } = await import("@otter/runtime/testing");
  return {
    ...(await original<typeof import("@otter/runtime/connections/graph")>()),
    askGraph: (answer: S.Decoder<unknown>, ...request: unknown[]) =>
      answering(async () => S.decodeUnknownSync(answer)(await graph(...request)))(),
    tellGraph: answering(graph),
  };
});
vi.mock("./folders.ts", () => ({
  folderLabel: () => "DRAFT",
  isSyncedFolder: () => true,
  stillInMailbox: () => Effect.succeed(true),
  wellKnownId: (_account: string, id: string) => Effect.succeed(id),
}));
vi.mock("../../storage/mail-store.ts", () => ({
  deleteMessage: vi.fn().mockReturnValue(Effect.void),
}));

const ME = "me@contoso.test";
const mail = { to: "you@example.com", subject: "Later", body: "Hello" };
const SEND_AT = Date.parse("2026-10-29T09:00:00Z");
const calls = () =>
  graph.mock.calls.map(([, path, init]) => [init?.method ?? "GET", path, init?.body]);

beforeEach(() => {
  graph.mockReset();
  graph.mockImplementation(async (_account: string, path: string, init?: { method?: string }) =>
    init?.method === "POST" && path === "/me/messages" ? { id: "m1" } : {},
  );
});

describe("Outlook scheduled sends", () => {
  it("sets the send time, holds the message in the Outbox, then sends it", async () => {
    expect(await Effect.runPromise(send(ME, mail, SEND_AT))).toEqual({ messageId: "m1" });
    expect(calls().slice(1)).toEqual([
      [
        "PATCH",
        "/me/messages/m1",
        {
          singleValueExtendedProperties: [
            { id: "SystemTime 0x3FEF", value: "2026-10-29T09:00:00.000Z" },
          ],
        },
      ],
      ["POST", "/me/messages/m1/move", { destinationId: "outbox" }],
      ["POST", "/me/messages/m1/send", undefined],
    ]);
  });

  it("sends at once without a time", async () => {
    await Effect.runPromise(send(ME, mail));
    expect(calls().slice(1)).toEqual([["POST", "/me/messages/m1/send", undefined]]);
  });

  it("deletes the message when it can't be held", async () => {
    graph.mockImplementation(async (_account: string, path: string, init?: { method?: string }) => {
      if (path.endsWith("/move")) throw new Error("Offline");
      return init?.method === "POST" && path === "/me/messages" ? { id: "m1" } : {};
    });
    await expect(Effect.runPromise(send(ME, mail, SEND_AT))).rejects.toThrow("Offline");
    expect(calls().at(-1)).toEqual(["POST", "/me/messages/m1/permanentDelete", undefined]);
  });

  it("cancels by deleting the held message, then purges it so it isn't left in Deleted Items", async () => {
    graph.mockImplementation(async (_account: string, path: string) =>
      path.includes("$select") ? { id: "m1", isDraft: true } : {},
    );
    expect(await Effect.runPromise(cancelScheduledSend(ME, "m1"))).toBe("cancelled");
    expect(calls()).toEqual([
      ["DELETE", "/me/messages/m1", undefined],
      ["GET", "/me/messages/m1?$select=id,isDraft", undefined],
      ["POST", "/me/messages/m1/permanentDelete", undefined],
    ]);
  });

  it("says when Outlook had already sent it, and puts it back in Sent Items", async () => {
    graph.mockImplementation(async (_account: string, path: string) =>
      path.includes("$select") ? { id: "m1", isDraft: false } : {},
    );
    expect(await Effect.runPromise(cancelScheduledSend(ME, "m1"))).toBe("sent");
    expect(calls()).toEqual([
      ["DELETE", "/me/messages/m1", undefined],
      ["GET", "/me/messages/m1?$select=id,isDraft", undefined],
      ["POST", "/me/messages/m1/move", { destinationId: "sentitems" }],
    ]);
  });

  it("counts a message deleted elsewhere as cancelled", async () => {
    graph.mockRejectedValueOnce(new GraphError(404, "ErrorItemNotFound", ""));
    expect(await Effect.runPromise(cancelScheduledSend(ME, "m1"))).toBe("cancelled");
  });

  it("holds a private copy and discards an unchanged draft only after submission", async () => {
    graph.mockImplementation(async (_account: string, path: string) =>
      path.startsWith("/me/messages/d1?")
        ? { id: "d1", isDraft: true, changeKey: "v1" }
        : { id: "m1" },
    );
    expect(await Effect.runPromise(scheduleSend(ME, mail, SEND_AT, "d1"))).toEqual({
      messageId: "m1",
    });
    expect(calls().map(([method, path]) => `${method} ${path}`)).toEqual([
      "GET /me/messages/d1?$select=id,isDraft,changeKey,parentFolderId",
      "POST /me/messages",
      "PATCH /me/messages/m1",
      "POST /me/messages/m1/move",
      "POST /me/messages/m1/send",
      "GET /me/messages/d1?$select=id,isDraft,changeKey,parentFolderId",
      "POST /me/messages/d1/move",
    ]);
  });

  it("never deletes the composer's draft when holding it fails", async () => {
    graph.mockImplementation(async (_account: string, path: string) => {
      if (path.endsWith("/move")) throw new Error("Offline");
      if (path.startsWith("/me/messages/d1?")) return { id: "d1", isDraft: true, changeKey: "v1" };
      return { id: "m1" };
    });
    await expect(Effect.runPromise(scheduleSend(ME, mail, SEND_AT, "d1"))).rejects.toThrow(
      "Offline",
    );
    expect(calls().at(-1)).toEqual(["POST", "/me/messages/m1/permanentDelete", undefined]);
    expect(
      calls().some(([method, path]) => method === "POST" && String(path).includes("/d1/")),
    ).toBe(false);
  });
});

describe("an attachment Outlook won't take", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("names the file for the user, and only the status for a report", async () => {
    graph.mockImplementation(async (_account: string, path: string, init?: { method?: string }) => {
      if (path.endsWith("/createUploadSession")) return { uploadUrl: "https://upload.test/s1" };
      return init?.method === "POST" && path === "/me/messages" ? { id: "m1" } : {};
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 413 })),
    );
    const bytes = new Uint8Array(4 * 1024 * 1024);
    const attachment = {
      name: "Synthetic-Tax-Return-2026.pdf",
      mimeType: "application/pdf",
      size: bytes.length,
      base64: toBase64(bytes),
    };
    const error = await Effect.runPromise(send(ME, { ...mail, attachments: [attachment] })).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(UserError);
    expect((error as UserError).message).toBe(
      "Couldn't upload Synthetic-Tax-Return-2026.pdf to Outlook (413).",
    );
    expect((error as UserError).reported).toBe("Couldn't upload an attachment to Outlook (413).");
  });
});

it("never submits or deletes a delayed Outlook draft after removal", async () => {
  const started = gate(),
    release = gate();
  graph.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { id: "old" };
  });
  const result = Effect.runPromise(send(ME, mail));
  await started.promise;
  await Effect.runPromise(closeMailbox(ME));
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(graph).toHaveBeenCalledOnce();
});

it("doesn't treat a missing isDraft flag as confirmation of an ambiguous send", async () => {
  graph
    .mockResolvedValueOnce({ id: "old" })
    .mockRejectedValueOnce(new SendUncertain())
    .mockResolvedValueOnce({ id: "old" });
  await expect(Effect.runPromise(send(ME, mail))).rejects.toBeInstanceOf(SendUncertain);
  expect(calls().some(([, path]) => String(path).endsWith("/permanentDelete"))).toBe(false);
});
