let ask: typeof globalThis.fetch;
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { Platform, SqlDatabase } from "@otter/core";
import { DEMO_ACCOUNTS } from "@otter/shared/demo-mailboxes";

const readLabels = S.decodeUnknownSync(S.Struct({ labelIds: S.Array(S.String) }));
const EMAIL = DEMO_ACCOUNTS[0]!.email;
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";

let shutdown: (() => Promise<void>) | undefined;
afterEach(async () => {
  await shutdown?.();
  shutdown = undefined;
  vi.unstubAllGlobals();
});

function memoryFiles(): Platform["files"] {
  const files = new Map<string, Uint8Array>();
  return {
    read: async (path) => files.get(path) ?? null,
    write: async (path, data) => {
      files.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
    },
    remove: async (path) => {
      files.delete(path);
    },
    list: async () => [],
  };
}

async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 1000; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function boot() {
  vi.resetModules();
  const fake = await import("@otter/core/fake");
  const { startCore, mailStore } = await import("@otter/core/testing");
  const sqlite = "node:sqlite";
  const { DatabaseSync } = (await import(/* @vite-ignore */ sqlite)) as {
    DatabaseSync: new (path: string) => SqlDatabase;
  };
  const database = new DatabaseSync(":memory:");
  const unused = () => {
    throw new Error("Not in this test.");
  };
  const platform = await fake.withFakeServices({
    request: async () => new Response("{}", { status: 401 }),
    kind: "web",
    appVersion: "test",
    log: () => {},
    database: () => database,
    files: memoryFiles(),
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    userFiles: { open: unused, save: unused, pick: unused },
    google: {} as Platform["google"],
    microsoft: {} as Platform["microsoft"],
    connect: unused,
    relayUrl: "",
    relaySession: "cookie",
    broadcast: () => {},
    notify: () => {},
    setUnreadCount: () => {},
    onResume: () => () => {},

    offlineDownloads: false,
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  const { webExtensions } = await import("./extensions");
  ask = platform.request!;
  platform.request = (input, init) => ask(input, init);
  const backend = await startCore(platform, webExtensions);
  shutdown = backend.shutdown;
  const { invoke } = backend;
  const gmail = (path: string, init: RequestInit = {}) =>
    ask(`${GMAIL}${path}`, { ...init, headers: { Authorization: `Bearer demo:${EMAIL}` } });
  return { mailStore, invoke, gmail };
}

describe("core's Gmail provider on the made-up mailbox", { timeout: 60_000 }, () => {
  it("a write to a message deleted elsewhere drops it instead of failing", async () => {
    const { mailStore, invoke, gmail } = await boot();
    const inbox = () => Effect.runPromise(mailStore.getMessageIdsForLabel(EMAIL, "INBOX"));
    await until(async () => (await inbox()).length > 0, "initial mailbox");
    const gone = (await inbox())[0]!;
    expect((await gmail(`/messages/${gone}`, { method: "DELETE" })).status).toBe(204);

    await invoke("gmail:modifyMessage", {
      accountId: EMAIL,
      messageId: gone,
      removeLabelIds: ["UNREAD"],
    });
    expect(await inbox()).not.toContain(gone);

    await expect(
      invoke("gmail:modifyMessage", {
        accountId: EMAIL,
        messageId: (await inbox())[0],
        addLabelIds: ["NO_SUCH_LABEL"],
      }),
    ).rejects.toMatchObject({
      _tag: "ProviderRefused",
      status: 400,
      message: expect.stringMatching(/400/),
    });
  });

  it("marks every unread message in a label read, on Gmail too", async () => {
    const { mailStore, invoke, gmail } = await boot();
    const unread = () => Effect.runPromise(mailStore.getUnreadIdsForLabel(EMAIL, "INBOX"));
    await until(async () => (await unread()).length > 0, "unread mail");
    const ids = await unread();

    await invoke("gmail:markLabelRead", { accountId: EMAIL, labelId: "INBOX" });
    expect(await unread()).toEqual([]);
    const labels = async () =>
      readLabels(await (await gmail(`/messages/${ids[0]}`)).json()).labelIds;
    await until(async () => !(await labels()).includes("UNREAD"), "the write to reach Gmail");
  });

  it("deleting a draft already deleted elsewhere succeeds", async () => {
    const { invoke, gmail } = await boot();
    const draft = await invoke<{ draftId: string }>("gmail:saveDraft", {
      accountId: EMAIL,
      to: EMAIL,
      subject: "Deleted elsewhere",
      body: "Gone",
    });
    expect((await gmail(`/drafts/${draft.draftId}`, { method: "DELETE" })).status).toBe(204);

    await expect(
      invoke("gmail:deleteDraft", { accountId: EMAIL, draftId: draft.draftId }),
    ).resolves.toEqual({ ok: true });
  });
});
