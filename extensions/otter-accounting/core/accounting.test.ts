import { setPlatform, writesUnderway, type Platform } from "@otter/core/testing";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { amendEntry, exportFile, openProof, proofFromMessage, saved } from "./accounting.ts";
import extension from "./index.ts";
import { saveList, forgetLists } from "./local.ts";

let user = "first";
const fetch = vi.fn<typeof globalThis.fetch>();
const files = {
  read: vi.fn(async (_path: string) => null as string | null),
  list: vi.fn(async () => [] as { name: string }[]),
  write: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
};
const userFiles = { open: vi.fn(), save: vi.fn(), pick: vi.fn() };
vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  getOtterUser: () => ({ id: user }),
  selectMailFile: () =>
    Effect.sync(() => {
      user = "other";
      return {
        subject: "Receipt",
        attachment: { filename: "file", mimeType: "text/plain", bytes: new Uint8Array([79, 75]) },
      };
    }),
}));

beforeEach(() => {
  user = "first";
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetch);
  setPlatform({
    files,
    userFiles,
    secrets: {
      get: async () => JSON.stringify({ user, token: "fixture", expiresAt: Date.now() + 600_000 }),
    },
  } as unknown as Platform);
});
afterEach(() => vi.unstubAllGlobals());

it("rejects an empty attachment ID instead of saving the entire message as proof", async () => {
  const save = extension.operations["otterAccounting:proofFromMessage"];
  await expect(
    Effect.runPromise(
      save({
        workspace: "workspace",
        accountId: "account",
        messageId: "message",
        attachmentId: "",
      }),
    ),
  ).rejects.toThrow("Invalid Otter Accounting request");
  expect(fetch).not.toHaveBeenCalled();
});

it("does not submit a proof fetched for another user's mail", async () => {
  await expect(
    Effect.runPromise(
      proofFromMessage("workspace", {
        accountId: "account",
        messageId: "message",
        attachmentId: "file",
      }),
    ),
  ).rejects.toThrow("Sign in");
  expect(fetch).not.toHaveBeenCalled();
});

it("drops a mutation result decoded after an account switch", async () => {
  fetch.mockResolvedValueOnce(
    Object.assign(Response.json({}), {
      json: async () => {
        user = "other";
        return { data: {}, batch: "batch" };
      },
    }),
  );
  await expect(Effect.runPromise(amendEntry("workspace", "entry", {}))).rejects.toThrow("Sign in");
});

it("does not open a proof or offer to save an export after a switch during download", async () => {
  fetch.mockResolvedValueOnce(
    Object.assign(new Response("proof"), {
      arrayBuffer: async () => {
        user = "other";
        return new ArrayBuffer(2);
      },
    }),
  );
  await expect(Effect.runPromise(openProof("workspace", "proof", "proof.pdf"))).rejects.toThrow(
    "Sign in",
  );
  expect(userFiles.open).not.toHaveBeenCalled();
  user = "first";
  fetch.mockResolvedValueOnce(
    Object.assign(new Response("export"), {
      text: async () => {
        user = "other";
        return "private";
      },
    }),
  );
  await expect(Effect.runPromise(exportFile("workspace", {}))).rejects.toThrow("Sign in");
  expect(userFiles.save).not.toHaveBeenCalled();
});

it("drops an old saved list after account switch", async () => {
  files.read.mockImplementationOnce(async () => {
    user = "other";
    return JSON.stringify({ at: 1, data: { data: ["old"] } });
  });
  expect(await Effect.runPromise(saved("workspaces", ""))).toBeNull();
  expect(files.read).toHaveBeenCalledOnce();
});

it("clears saved lists after already accepted writes finish", async () => {
  let begin!: () => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  let release!: () => void;
  files.write.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        begin();
        release = resolve;
      }),
  );
  files.list
    .mockResolvedValueOnce([{ name: "private.json" }])
    .mockResolvedValueOnce([{ name: "private.json" }]);
  Effect.runPromise(saveList(user, "workspaces", { data: [] }));
  await started;
  expect(writesUnderway()).toBe(true);
  user = "other";
  const forgetting = Effect.runPromise(forgetLists());
  await Promise.resolve();
  expect(files.list).not.toHaveBeenCalled();
  release();
  await forgetting;
  expect(writesUnderway()).toBe(false);
  expect(files.remove).toHaveBeenCalledWith("otter-accounting/lists/private.json");
});

it("reads totals larger than the per-entry limit without dropping the account", async () => {
  const balanceMinor = 1e13 + 1;
  const data = {
    accounts: [
      {
        id: "cash",
        name: "Cash",
        kind: "cash",
        currency: "EUR",
        institution: null,
        number: null,
        openingMinor: 1e13,
        balanceMinor,
        archived: false,
        entryCount: 1,
        lastBookedOn: "2026-03-03",
      },
    ],
    balances: [{ currency: "EUR", balanceMinor }],
    uncategorized: 1,
    transfersToPair: 0,
    proofsToMatch: 0,
  };
  fetch.mockResolvedValueOnce(Response.json({ data }));
  await expect(
    Effect.runPromise(extension.operations["otterAccounting:overview"]({ workspace: "one" })),
  ).resolves.toEqual(data);
});

it("does not queue a refused entry when the error body times out", async () => {
  vi.useFakeTimers();
  try {
    fetch.mockResolvedValueOnce(
      Object.assign(new Response(null, { status: 403 }), {
        json: () => new Promise<never>(() => {}),
      }),
    );
    const result = expect(
      Effect.runPromise(
        extension.operations["otterAccounting:addEntry"]({
          workspace: "one",
          input: {
            accountId: "cash",
            bookedOn: "2026-03-03",
            amountMinor: 123,
            description: "Lunch",
            key: "lunch123",
          },
        }),
      ),
    ).rejects.toThrow("Otter Accounting answered 403.");
    await vi.advanceTimersByTimeAsync(60_001);
    await result;
    expect(files.write).not.toHaveBeenCalled();
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
