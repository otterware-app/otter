import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { gate } from "@otter/runtime/testing";
import { closeMailbox } from "@otter/runtime/connections/session";
import { GraphError } from "@otter/runtime/connections/graph";
import type { DraftSave } from "../provider.ts";
import { DraftChanged } from "../provider.ts";
import { saveDraft } from "./send.ts";

type Call = { method: string; path: string; headers?: Record<string, string> };
type Draft = { changeKey: string; folder: string; files: string[] };

const state = vi.hoisted(() => ({
  drafts: new Map<string, Draft>(),
  kv: new Map<string, string>(),
  calls: [] as Call[],
  onPatch: undefined as undefined | ((id: string) => unknown),
  version: 1,
}));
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
  folderLabel: (_account: string, folder: string) => (folder === "bin" ? "TRASH" : "DRAFT"),
  isSyncedFolder: () => true,
  stillInMailbox: () => Effect.succeed(true),
  wellKnownId: (_account: string, id: string) => Effect.succeed(id),
}));
vi.mock("./draft-files.ts", async () => {
  const { answering } = await import("@otter/runtime/testing");
  return {
    draftFiles: answering(async (_account: string, id: string) =>
      state.drafts.get(id)!.files.map((file) => ({ id: file })),
    ),
    attach: answering(async (_account: string, id: string, files: { name: string }[]) => {
      if (files.some(({ name }) => name === "refused")) throw new Error("Refused file");
      state.calls.push({ method: "ATTACH", path: files.map(({ name }) => name).join() });
      const draft = state.drafts.get(id)!;
      draft.files.push(...files.map(({ name }) => name));
      draft.changeKey = `v${++state.version}`;
      return files;
    }),
    verifyUpload: answering(async () => {}),
  };
});
vi.mock("../../storage/mail-store.ts", () => ({
  getKv: (key: string) => Effect.sync(() => state.kv.get(key) ?? null),
  setKv: (key: string, value: string) => Effect.sync(() => state.kv.set(key, value)),
  getThreadMessages: () => Effect.sync(() => []),
}));

const ME = "me@contoso.test";
const file = (name: string) => ({ name, mimeType: "text/plain", size: 2, base64: "aGk=" });
const mail: DraftSave = { to: "you@example.com", subject: "Later", body: "Hello" };
const notFound = () => new GraphError(404, "ErrorItemNotFound", "");
const stale = () => new GraphError(412, "ErrorIrresolvableConflict", "");
const paths = () => state.calls.map(({ method, path }) => `${method} ${path.split("?")[0]}`);

beforeEach(() => {
  state.drafts = new Map([["d1", { changeKey: "v1", folder: "drafts", files: [] }]]);
  state.kv.clear();
  state.calls = [];
  state.onPatch = undefined;
  state.version = 1;
  graph
    .mockReset()
    .mockImplementation(
      async (
        _account: string,
        path: string,
        init: { method?: string; headers?: Record<string, string> } = {},
      ) => {
        const { method = "GET", headers } = init;
        state.calls.push({ method, path, headers });
        if (method === "POST" && path === "/me/messages") {
          state.drafts.set("new", { changeKey: "n1", folder: "drafts", files: [] });
          return { id: "new", changeKey: "n1", conversationId: "t-new" };
        }
        const [, id = "", action] = /^\/me\/messages\/([^/?]+)(?:\/([^?]+))?/.exec(path) ?? [];
        const draft = state.drafts.get(id);
        if (!draft) throw notFound();
        if (action === "permanentDelete") return state.drafts.delete(id);
        if (action?.startsWith("attachments/")) {
          draft.files = draft.files.filter((name) => name !== action.split("/")[1]);
          return {};
        }
        if (method === "PATCH") {
          await state.onPatch?.(id);
          draft.changeKey = `v${++state.version}`;
        }
        return {
          id,
          isDraft: true,
          changeKey: draft.changeKey,
          parentFolderId: draft.folder,
          conversationId: "t1",
          "@odata.etag": `W/"${draft.changeKey}"`,
        };
      },
    );
});

it("updates the draft in place, only against the version the editor read", async () => {
  expect(
    await Effect.runPromise(saveDraft(ME, { ...mail, draftId: "d1", expectRevision: "v1" })),
  ).toEqual({
    draftId: "d1",
    messageId: "d1",
    threadId: "t1",
    revision: "v2",
  });
  expect(state.calls.find(({ method }) => method === "PATCH")?.headers).toEqual({
    "If-Match": 'W/"v1"',
  });
});

it("writes nothing over a draft that changed since the editor read it", async () => {
  await expect(
    Effect.runPromise(saveDraft(ME, { ...mail, draftId: "d1", expectRevision: "v0" })),
  ).rejects.toBeInstanceOf(DraftChanged);
  expect(state.calls.map(({ method }) => method)).toEqual(["GET"]);
});

it("reports a change Outlook noticed between the read and the write", async () => {
  state.onPatch = () => {
    throw stale();
  };
  await expect(Effect.runPromise(saveDraft(ME, { ...mail, draftId: "d1" }))).rejects.toBeInstanceOf(
    DraftChanged,
  );
  expect(paths()).not.toContain("POST /me/messages");
});

it("never recreates a deleted draft the editor expected to find, but does when it expected nothing", async () => {
  for (const lose of [
    () => state.drafts.delete("d1"),
    () => state.drafts.set("d1", { changeKey: "v1", folder: "bin", files: [] }),
  ]) {
    lose();
    await expect(
      Effect.runPromise(saveDraft(ME, { ...mail, draftId: "d1", expectRevision: "v1" })),
    ).rejects.toBeInstanceOf(DraftChanged);
    expect(paths()).not.toContain("POST /me/messages");
    expect(await Effect.runPromise(saveDraft(ME, { ...mail, draftId: "d1" }))).toMatchObject({
      draftId: "new",
      revision: "n1",
    });
    expect(paths()).not.toContain("PATCH /me/messages/d1");
    state.calls = [];
  }
});

it("passes other failures on without creating a second draft", async () => {
  state.onPatch = () => {
    throw new GraphError(503, "ServiceUnavailable", "");
  };
  await expect(Effect.runPromise(saveDraft(ME, { ...mail, draftId: "d1" }))).rejects.toMatchObject({
    status: 503,
  });
  expect(paths()).not.toContain("POST /me/messages");
});

it("uploads files again only when they or the draft changed since the last save", async () => {
  const attachments = [file("a.txt")];
  const save = (files = attachments) =>
    Effect.runPromise(saveDraft(ME, { ...mail, draftId: "d1", attachments: files }));
  const uploads = () => paths().filter((path) => path.startsWith("ATTACH"));

  await save();
  expect(uploads()).toEqual(["ATTACH a.txt"]);
  await save();
  expect(uploads()).toEqual(["ATTACH a.txt"]);
  state.drafts.get("d1")!.changeKey = `v${++state.version}`;
  await save();
  expect(uploads()).toEqual(["ATTACH a.txt", "ATTACH a.txt"]);
  expect(state.drafts.get("d1")!.files).toEqual(["a.txt"]);
  await save([file("b.txt")]);
  expect(state.drafts.get("d1")!.files).toEqual(["b.txt"]);
  await save([]);
  expect(state.drafts.get("d1")!.files).toEqual([]);
});

it("leaves no half-made draft when a new one's file is refused", async () => {
  await expect(
    Effect.runPromise(saveDraft(ME, { ...mail, attachments: [file("refused")] })),
  ).rejects.toThrow("Refused file");
  expect(state.drafts.has("new")).toBe(false);
  expect(state.kv.size).toBe(0);
});

it("refuses to call a draft saved when another app edited it meanwhile", async () => {
  const answered = graph.getMockImplementation()!;
  graph.mockImplementation(async (account: string, path: string, init?: { method?: string }) => {
    const answer = await answered(account, path, init);
    if (init?.method === "PATCH") state.drafts.get("d1")!.changeKey = "theirs";
    return answer;
  });
  state.kv.set(`outlookDraftAttachments:${ME}:d1`, "{");
  await expect(Effect.runPromise(saveDraft(ME, { ...mail, draftId: "d1" }))).rejects.toBeInstanceOf(
    DraftChanged,
  );
});

it("stops before the next write once the mailbox closes", async () => {
  const started = gate(),
    release = gate();
  state.onPatch = async () => {
    started.resolve();
    await release.promise;
  };
  const saving = Effect.runPromise(
    saveDraft(ME, { ...mail, draftId: "d1", attachments: [file("a.txt")] }),
  );
  await started.promise;
  await Effect.runPromise(closeMailbox(ME));
  release.resolve();
  await expect(saving).rejects.toThrow();
  expect(paths()).toEqual(["GET /me/messages/d1", "PATCH /me/messages/d1"]);
  expect(state.kv.size).toBe(0);
});
