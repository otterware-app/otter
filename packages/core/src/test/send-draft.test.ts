import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { DEMO_OUTLOOK_ACCOUNT } from "@otter/shared/demo-mailboxes";
import type { SendMessageParams } from "@otter/contracts/mail-operations";

import { demoMicrosoftAuth, installFakeOutlook } from "../fake/outlook.ts";
import { listAccounts } from "@otter/runtime/connections/account-store";
import { drafts } from "@otter/extension-mail/core/operations/drafts";
import { delivery } from "@otter/extension-mail/core/operations/send";
import * as S from "effect/Schema";
import { message as messageSchema } from "@otter/extension-mail/core/providers/outlook/answers";
import { askGraph, tellGraph } from "@otter/runtime/connections/graph";
import { messagePath } from "@otter/extension-mail/core/providers/outlook/messages";
import { outlookProvider } from "@otter/extension-mail/core/providers/outlook/index";
import { gmailProvider } from "@otter/extension-mail/core/providers/gmail/index";
import { imapProvider } from "@otter/extension-mail/core/providers/imap/index";
import { SendUncertain } from "@otter/extension-mail/core/providers/provider";
import { toBase64 } from "@otter/shared/bytes";
import { closeMailboxes } from "@otter/runtime/connections/session";
import { listSchedules } from "@otter/extension-mail/core/sync/mail-schedule";
import { setPlatform, type Platform } from "@otter/runtime/platform";
import { drainWrites } from "@otter/runtime/writes";
import { gate } from "@otter/runtime/testing";

vi.mock("@otter/extension-mail/core/sync/notifier", () => ({
  updateDockBadge: () => Effect.sync(() => {}),
}));

const accountId = DEMO_OUTLOOK_ACCOUNT.email;
const account = { id: accountId, email: accountId, name: "Me", provider: "outlook" };
const accounts = [
  account,
  { ...account, id: "gmail", provider: "gmail" },
  { ...account, id: "imap", provider: "imap" },
];
const local = {
  accountId,
  sessionKey: "composer",
  to: "team@example.test",
  cc: "copy@example.test",
  bcc: "private@example.test",
  subject: "Plans",
  body: "The original",
  attachments: [{ name: "notes.txt", mimeType: "text/plain", base64: "YWJj", size: 3 }],
};
const remote = {
  ...local,
  to: "other@example.test",
  cc: "",
  bcc: "",
  body: "Edited elsewhere",
  attachments: [{ ...local.attachments[0], base64: "eHl6" }],
};
const send = (patch: Partial<SendMessageParams> = {}) =>
  Effect.runPromise(delivery.sendMessage({ ...local, ...patch }));

let database: DatabaseSync;
let host: Platform;
let fake: typeof fetch;
beforeEach(async () => {
  database = new DatabaseSync(":memory:");
  const files: Platform["files"] = {
    read: async (name) =>
      name === "accounts.json" ? new TextEncoder().encode(JSON.stringify(accounts)) : null,
    write: async () => {},
    remove: async () => {},
    list: async () => [],
  };
  host = {
    database: () => database,
    log: vi.fn(),
    broadcast: vi.fn(),
    files,
    microsoft: demoMicrosoftAuth(),
  } as unknown as Platform;
  setPlatform(host);
  vi.stubGlobal("fetch", async () => {
    throw new Error("Unmocked request");
  });
  await installFakeOutlook(files);
  fake = fetch;
  await Effect.runPromise(listAccounts());
  await Effect.runPromise(outlookProvider.listLabels(accountId));
});

afterEach(async () => {
  await Effect.runPromise(drainWrites);
  await Effect.runPromise(closeMailboxes);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  database.close();
});

async function save() {
  const saved = await Effect.runPromise(drafts.saveDraft(local));
  if ("conflict" in saved || "gone" in saved || !saved.revision) throw new Error("Draft not saved");
  return { draftId: saved.draftId, revision: saved.revision };
}

async function checkMessage(id: string, expected: typeof local) {
  const path = messagePath(id);
  const message = await Effect.runPromise(askGraph(messageSchema, accountId, path));
  if (message.isDraft)
    expect(await Effect.runPromise(outlookProvider.getDraftVersion(accountId, id))).toBe(id);
  const files = await Effect.runPromise(
    askGraph(
      S.Struct({ value: S.Array(S.Struct({ name: S.String, contentBytes: S.String })) }),
      accountId,
      path + "/attachments",
    ),
  );
  for (const [field, address] of [
    ["toRecipients", expected.to],
    ["ccRecipients", expected.cc],
    ["bccRecipients", expected.bcc],
  ] as const) {
    expect(message[field]?.map((r) => r.emailAddress?.address)).toEqual(address ? [address] : []);
  }
  expect(files.value.map((file) => [file.name, file.contentBytes])).toEqual(
    expected.attachments.map((file) => [file.name, file.base64]),
  );
  return message;
}

it("sends the local recipients and bytes after a conflicting remote attachment failed to load", async () => {
  const { draftId, revision } = await save();
  const changed = await Effect.runPromise(
    outlookProvider.saveDraft(accountId, { ...remote, draftId }),
  );
  expect(
    await Effect.runPromise(drafts.saveDraft({ ...local, draftId, expectRevision: revision })),
  ).toMatchObject({ conflict: true, revision: changed.revision });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input.endsWith("/$value")) throw new Error("Attachment unavailable");
    return fake(input, init);
  });
  await expect(
    Effect.runPromise(outlookProvider.fetchAttachment(accountId, draftId, "0")),
  ).rejects.toThrow("Attachment unavailable");
  const result = await send({ draftId });
  if (result.status !== "sent" || !result.messageId) throw new Error("No submitted message");
  expect((await checkMessage(result.messageId, local)).isDraft).toBe(false);
  expect((await checkMessage(draftId, remote)).isDraft).toBe(true);
  expect(
    await Effect.runPromise(
      drafts.saveDraft({
        ...remote,
        sessionKey: "another-editor",
        draftId,
        expectRevision: changed.revision,
      }),
    ),
  ).toMatchObject({ draftId, messageId: draftId });
  expect(await send({ draftId, sessionKey: "duplicate" })).toEqual(result);
});

it.each([false, true])(
  "blocks a stale explicit revision before submission (scheduled %s)",
  async (later) => {
    const { draftId, revision } = await save();
    await Effect.runPromise(outlookProvider.saveDraft(accountId, { ...remote, draftId }));
    const sending = vi.spyOn(globalThis, "fetch");
    await expect(
      send({
        draftId,
        expectRevision: revision,
        scheduledAt: later ? Date.now() + 60_000 : undefined,
      }),
    ).rejects.toThrow(/draft.*changed/i);
    expect(sending.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect((await checkMessage(draftId, remote)).isDraft).toBe(true);
    expect(await Effect.runPromise(listSchedules())).toEqual([]);
  },
);

it.each([true, false])(
  "keeps a concurrent remote edit writable after sending (explicit revision %s)",
  async (explicit) => {
    const { draftId, revision } = await Effect.runPromise(
      outlookProvider.saveDraft(accountId, local),
    );
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (input.endsWith("/send"))
        await Effect.runPromise(outlookProvider.saveDraft(accountId, { ...remote, draftId }));
      return fake(input, init);
    });
    const result = await send({ draftId, expectRevision: explicit ? revision : undefined });
    if (result.status !== "sent" || !result.messageId) throw new Error("No submitted message");
    expect((await checkMessage(result.messageId, local)).isDraft).toBe(false);
    const changed = await checkMessage(draftId, remote);
    expect(changed.isDraft).toBe(true);
    expect(
      await Effect.runPromise(
        drafts.saveDraft({
          ...remote,
          draftId,
          sessionKey: "reopened",
          expectRevision: changed.changeKey,
        }),
      ),
    ).toMatchObject({ draftId, messageId: draftId });
  },
);

it("keeps revisions separate when another local editor changes the same Outlook draft", async () => {
  const { draftId } = await save();
  await Effect.runPromise(drafts.saveDraft({ ...remote, draftId, sessionKey: "second" }));
  const result = await send({ draftId });
  if (result.status !== "sent" || !result.messageId) throw new Error("No submitted message");
  expect((await checkMessage(result.messageId, local)).isDraft).toBe(false);
  expect((await checkMessage(draftId, remote)).isDraft).toBe(true);
});

it("claims the staged draft before Outlook answers, even for a send without a composer", async () => {
  const started = gate();
  const release = gate();
  const staged: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input.endsWith("/send")) {
      staged.push(decodeURIComponent(input.split("/").at(-2)!));
      if (staged.length === 1) {
        started.resolve();
        await release.promise;
      }
    }
    return fake(input, init);
  });
  const pending = send({ sessionKey: undefined });
  await started.promise;
  const other = { sessionKey: "other" };
  try {
    expect(await send({ ...other, draftId: staged[0] })).toEqual({ status: "uncertain" });
  } finally {
    release.resolve();
  }
  const result = await pending;
  expect(result).toEqual({ status: "sent", messageId: staged[0] });
  expect(await send(other)).toEqual(result);
  expect(staged).toHaveLength(1);
});

it("keeps the provider id protected across restart if SQLite cannot save the review", async () => {
  const draft = await Effect.runPromise(outlookProvider.saveDraft(accountId, local));
  await Effect.runPromise(listSchedules());
  database.exec(
    "CREATE TRIGGER refusal BEFORE INSERT ON mail_schedule BEGIN SELECT RAISE(ABORT,'disk full'); END;",
  );
  vi.spyOn(outlookProvider, "send").mockReturnValueOnce(
    Effect.fail(new SendUncertain({ draftId: draft.draftId })),
  );
  expect(await send()).toEqual({ status: "uncertain" });
  expect(await Effect.runPromise(listSchedules())).toEqual([]);
  await Effect.runPromise(closeMailboxes);
  setPlatform({ ...host });
  await Effect.runPromise(listAccounts());
  const reopened = { sessionKey: "reopened", draftId: draft.draftId };
  expect(await Effect.runPromise(drafts.saveDraft({ ...local, ...reopened }))).toMatchObject({
    gone: true,
  });
  expect(await send({ sessionKey: reopened.sessionKey })).toEqual({ status: "uncertain" });
  expect(await send(reopened)).toEqual({ status: "uncertain" });
  expect((await checkMessage(draft.draftId, local)).isDraft).toBe(true);
});

it.each([gmailProvider, imapProvider])(
  "checks missing or stale $kind drafts before any write",
  async (provider) => {
    const version = vi
      .spyOn(provider, "getDraftVersion")
      .mockReturnValueOnce(Effect.succeed(null))
      .mockReturnValueOnce(Effect.succeed("remote"));
    const submit = vi.spyOn(provider, "send").mockReturnValue(Effect.succeed({}));
    const submitDraft = vi.spyOn(provider, "sendDraft").mockReturnValue(Effect.succeed({}));
    const save = vi
      .spyOn(provider, "saveDraft")
      .mockReturnValue(Effect.succeed({ draftId: "draft" }));
    const source = { accountId: provider.kind, draftId: "draft", expectRevision: "local" };
    await expect(send(source)).rejects.toThrow(/draft.*changed/i);
    await expect(send({ ...source, scheduledAt: Date.now() + 60_000 })).rejects.toThrow(
      /draft.*changed/i,
    );
    expect(version).toHaveBeenCalledTimes(2);
    expect(submit).not.toHaveBeenCalled();
    expect(submitDraft).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(await Effect.runPromise(listSchedules())).toEqual([]);
  },
);

it("removes the original draft after a sender change only at the saved revision", async () => {
  const { draftId, revision } = await save();
  const remove = vi.spyOn(outlookProvider, "deleteDraft");
  const request = { accountId, draftId, sessionKey: local.sessionKey };
  await expect(
    Effect.runPromise(drafts.deleteDraft({ ...request, expectRevision: "older" })),
  ).resolves.toEqual({ ok: false });
  expect(remove).not.toHaveBeenCalled();
  await expect(
    Effect.runPromise(drafts.deleteDraft({ ...request, expectRevision: revision })),
  ).resolves.toEqual({ ok: true });
  expect(remove).toHaveBeenCalledExactlyOnceWith(accountId, draftId, revision);
});

it("keeps an Outlook edit made after the discard preflight", async () => {
  const { draftId, revision } = await save();
  const remove = outlookProvider.deleteDraft;
  vi.spyOn(outlookProvider, "deleteDraft").mockImplementationOnce((...args) =>
    outlookProvider
      .saveDraft(accountId, { ...remote, draftId })
      .pipe(Effect.andThen(remove(...args))),
  );
  const request = { accountId, sessionKey: local.sessionKey, draftId, expectRevision: revision };
  expect(await Effect.runPromise(drafts.deleteDraft(request))).toEqual({ ok: false });
  await checkMessage(draftId, remote);
});

it("treats a refused Outlook move as a changed draft", async () => {
  const { draftId, revision } = await save();
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (!input.endsWith("/move")) return fake(input, init);
    expect(new Headers(init?.headers).get("If-Match")).toBe(`W/"${revision}"`);
    return new Response(null, { status: 412 });
  });
  const request = { accountId, sessionKey: local.sessionKey, draftId, expectRevision: revision };
  expect(await Effect.runPromise(drafts.deleteDraft(request))).toEqual({ ok: false });
  await checkMessage(draftId, local);
});

it("doesn't recreate an Outlook draft removed after the save preflight", async () => {
  const { draftId, revision } = await save();
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (init?.method === "PATCH")
      await Effect.runPromise(
        tellGraph(accountId, messagePath(draftId) + "/permanentDelete", { method: "POST" }),
      );
    if (init?.method === "POST") writes.push(input);
    return fake(input, init);
  });
  const result = await Effect.runPromise(
    drafts.saveDraft({ ...local, draftId, expectRevision: revision }),
  );
  expect(result).toEqual({ gone: true, draftId });
  expect(writes.some((url) => url.endsWith("/me/messages"))).toBe(false);
});

it.each([false, true])(
  "never claims an outside edit made after the Outlook PATCH (replace files %s)",
  async (replaceFiles) => {
    const { draftId, revision } = await save();
    let edited = false;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const response = await fake(input, init);
      if (!edited && init?.method === "PATCH") {
        edited = true;
        if (replaceFiles)
          await Effect.runPromise(outlookProvider.saveDraft(accountId, { ...remote, draftId }));
        else
          await Effect.runPromise(
            tellGraph(accountId, messagePath(draftId), {
              method: "PATCH",
              body: { subject: "Edited elsewhere" },
            }),
          );
      }
      return response;
    });
    const result = await Effect.runPromise(
      drafts.saveDraft({
        ...local,
        draftId,
        expectRevision: revision,
        subject: "Local edit",
        attachments: replaceFiles ? [] : local.attachments,
      }),
    );
    const current = await checkMessage(draftId, replaceFiles ? remote : local);
    expect(result).toMatchObject({ conflict: true, draftId, revision: current.changeKey });
  },
);

it.each(["body", "attachment"])(
  "recognizes a concurrent %s change during the final Outlook upload",
  async (change) => {
    const { draftId, revision } = await save();
    const edited = { ...local, draftId, attachments: remote.attachments };
    let replaced = false;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const response = await fake(input, init);
      if (!replaced && input.endsWith("/attachments") && init?.method === "POST") {
        replaced = true;
        if (change === "attachment")
          await Effect.runPromise(outlookProvider.saveDraft(accountId, { ...local, draftId }));
        else
          await Effect.runPromise(
            tellGraph(accountId, messagePath(draftId), {
              method: "PATCH",
              body: { body: { contentType: "html", content: "Edited elsewhere" } },
            }),
          );
      }
      return response;
    });
    const result = await Effect.runPromise(
      drafts.saveDraft({ ...edited, expectRevision: revision }),
    );
    const current = await checkMessage(draftId, change === "attachment" ? local : edited);
    expect(result).toMatchObject({ conflict: true, draftId, revision: current.changeKey });
  },
);

it.each(["receipt", "missing receipt", "replaced file"])(
  "verifies chunked Outlook uploads without touching inline artwork (%s)",
  async (scenario) => {
    const { draftId } = await save();
    const path = messagePath(draftId) + "/attachments";
    await Effect.runPromise(
      tellGraph(accountId, path, {
        method: "POST",
        body: { name: "logo.png", contentType: "image/png", contentBytes: "YWJj", isInline: true },
      }),
    );
    const revision = await Effect.runPromise(outlookProvider.getDraftRevision!(accountId, draftId));
    const bytes = new Uint8Array(4 * 1024 * 1024);
    const file = {
      name: "large.bin",
      mimeType: "application/octet-stream",
      size: bytes.length,
      base64: toBase64(bytes),
    };
    let reads = 0;
    let completed = 0;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (input.endsWith("/$value")) reads++;
      const response = await fake(input, init);
      if (init?.method !== "PUT" || response.status !== 201) return response;
      completed++;
      if (scenario === "missing receipt") return response;
      const { value } = await Effect.runPromise(
        askGraph(
          S.Struct({ value: S.Array(S.Struct({ id: S.String, name: S.String })) }),
          accountId,
          path + "?$select=id,name",
        ),
      );
      const id = value.find((entry) => entry.name === file.name)!.id;
      if (scenario === "receipt") {
        const location = `https://outlook.example.test/Messages('m')/Attachments('${encodeURIComponent(id)}')`;
        return new Response(null, { status: 201, headers: { Location: location } });
      }
      await Effect.runPromise(
        tellGraph(accountId, path + "/" + encodeURIComponent(id), { method: "DELETE" }),
      );
      bytes[bytes.length - 1] = 1;
      await Effect.runPromise(
        tellGraph(accountId, path, {
          method: "POST",
          body: { name: file.name, contentType: file.mimeType, contentBytes: toBase64(bytes) },
        }),
      );
      return response;
    });
    const result = await Effect.runPromise(
      drafts.saveDraft({ ...local, draftId, expectRevision: revision!, attachments: [file] }),
    );
    expect(completed).toBe(1);
    if (scenario === "replaced file") {
      expect(result).toMatchObject({ conflict: true, draftId });
      return;
    }
    expect(reads).toBe(scenario === "receipt" ? 0 : 1);
    expect(result).toMatchObject({ draftId, messageId: draftId });
    expect(result).not.toHaveProperty("conflict");
    const { value } = await Effect.runPromise(
      askGraph(
        S.Struct({
          value: S.Array(S.Struct({ name: S.String, size: S.Finite, isInline: S.Boolean })),
        }),
        accountId,
        path + "?$select=name,size,isInline",
      ),
    );
    expect(value).toMatchObject([
      { name: "logo.png", isInline: true },
      { name: file.name, size: file.size, isInline: false },
    ]);
  },
);

it("recovers a minimized draft during its first save and after the mailbox restarts", async () => {
  const started = gate();
  const release = gate();
  const original = outlookProvider.saveDraft.bind(outlookProvider);
  const write = vi.spyOn(outlookProvider, "saveDraft").mockImplementationOnce((...args) =>
    Effect.gen(function* () {
      started.resolve();
      yield* Effect.promise(() => release.promise);
      return yield* original(...args);
    }),
  );
  const recover = (sessionKey = local.sessionKey) =>
    Effect.runPromise(drafts.getDraftForSession({ accountId, sessionKey }));
  const saving = save();
  await started.promise;
  const reading = recover();
  try {
    expect(await recover("another-composer")).toBeNull();
  } finally {
    release.resolve();
  }
  const { draftId } = await saving;
  const pointer = { draftId, messageId: draftId };
  expect(await reading).toEqual(pointer);
  await Effect.runPromise(closeMailboxes);
  expect(await recover()).toEqual(pointer);
  expect(write).toHaveBeenCalledTimes(1);
  expect(await Effect.runPromise(drafts.deleteDraft({ accountId, draftId }))).toEqual({ ok: true });
  expect(await recover()).toBeNull();
});

it("remembers a rejected composer when it retries without its draft id", async () => {
  const { draftId } = await save();
  const result = await send({ draftId });
  const sessionKey = "other-composer";
  await expect(send({ draftId, sessionKey, body: "different" })).rejects.toThrow(
    /already submitted/i,
  );
  expect(await send({ sessionKey })).toEqual(result);
});
