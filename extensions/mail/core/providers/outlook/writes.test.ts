import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { BatchRequest } from "@otter/runtime/connections/graph";
import type { LabelChange } from "../provider.ts";
import type { Mailbox } from "./folders.ts";
import type { ApiMessage } from "./messages.ts";
import { modifyMessage, modifyThread, updateLabel } from "./writes.ts";

const state = vi.hoisted(() => ({
  kv: new Map<string, string>(),
  messages: [] as unknown[],
  requests: [] as unknown[],
  categories: [] as { id: string; displayName: string; color?: string }[],
  after: undefined as unknown,
  relabelled: [] as string[],
}));

vi.mock("../../storage/database.ts", () => ({ atomic: <A>(work: A) => work }));
vi.mock("@otter/runtime/connections/graph", async (original) => ({
  ...(await original()),
  askGraph: (_answer: unknown, ...request: Parameters<typeof graph>) =>
    Effect.sync(() => graph(...request)),
  tellGraph: (...request: Parameters<typeof graph>) => Effect.sync(() => void graph(...request)),
  askGraphAll: () => Effect.sync(() => state.messages),
  graphBatch: (_account: string, requests: BatchRequest[]) =>
    Effect.sync(() =>
      requests.map(({ method, url, body }) => {
        if (method === "GET") return { status: 200, body: state.messages[0] };
        state.requests.push([method, url, body]);
        return { status: 200, body: {} };
      }),
    ),
}));
vi.mock("./folders.ts", async (original) => ({
  ...(await original<typeof import("./folders.ts")>()),
  readMailbox: () => Effect.sync(() => state.after),
}));
vi.mock("../../storage/mail-store.ts", () => ({
  getKv: (key: string) => Effect.sync(() => state.kv.get(key) ?? null),
  setKv: (key: string, value: string) => Effect.sync(() => state.kv.set(key, value)),
  getMessageIdsForLabel: () => Effect.succeed([]),
  applyHistoryChanges: () => Effect.void,
}));
vi.mock("../../storage/pending-label-writes.ts", () => ({
  renamePendingLabel: (_account: string, from: string, to: string) =>
    state.relabelled.push(`${from} > ${to}`),
}));

function graph(
  _account: string,
  path: string,
  { method = "GET", body }: { method?: string; body?: unknown } = {},
) {
  if (path === "/me/outlook/masterCategories" && method === "GET")
    return { value: state.categories };
  state.requests.push([method, path, body]);
  return path.endsWith("/move") ? { id: "moved" } : {};
}

const ME = "me@contoso.test";
const folder = (id: string, name: string, labelId: string | null = `folder:${id}`) => ({
  id,
  name,
  parentId: null,
  unread: 0,
  total: 0,
  labelId,
});
const mailbox: Mailbox = {
  wellKnown: {
    inbox: "inbox",
    sentitems: "sent",
    drafts: "drafts",
    deleteditems: "bin",
    junkemail: "junk",
    archive: "archive",
    scheduled: "later",
  },
  folders: [
    folder("inbox", "Inbox", "INBOX"),
    folder("sent", "Sent", "SENT"),
    folder("drafts", "Drafts", "DRAFT"),
    folder("bin", "Deleted", "TRASH"),
    folder("junk", "Junk", "SPAM"),
    folder("archive", "Archive", "ARCHIVE"),
    folder("later", "Scheduled", "SNOOZED"),
    folder("work", "Work"),
    folder("plans", "Work/Plans"),
    folder("home", "Home"),
  ],
  categories: [],
};
const message = (patch: Partial<ApiMessage> = {}): ApiMessage => ({
  id: "m",
  parentFolderId: "inbox",
  isRead: true,
  from: { emailAddress: { address: ME } },
  ...patch,
});

beforeEach(() => {
  state.kv.set(`outlookMailbox:${ME}`, JSON.stringify(mailbox));
  state.requests = [];
  state.relabelled = [];
  state.categories = [];
  state.after = mailbox;
});

async function writes(m: ApiMessage, change: LabelChange, thread = false) {
  state.requests = [];
  state.messages = [m];
  if (thread) await Effect.runPromise(modifyThread(ME, "t", change));
  else await Effect.runPromise(modifyMessage(ME, "m", change));
  return state.requests as [string, string, Record<string, unknown>][];
}
const movedTo = async (...args: Parameters<typeof writes>) =>
  (await writes(...args)).find(([, path]) => path === "/me/messages/m/move")?.[2].destinationId;
const patchOf = async (...args: Parameters<typeof writes>) =>
  (await writes(...args)).find(([method]) => method === "PATCH")?.[2];

describe("Choosing the folder a label change moves a message to", () => {
  it("prefers Trash, then Junk, then a folder, whatever the order they were asked in", async () => {
    const add = ["INBOX", "SNOOZED", "ARCHIVE", "folder:work", "SPAM", "TRASH"];
    const from = message({ parentFolderId: "home" });
    const order: unknown[] = [];
    while (add.length) {
      order.push(await movedTo(from, { addLabelIds: [...add] }));
      add.pop();
    }
    expect(order).toEqual(["bin", "junk", "work", "archive", "later", "inbox"]);
  });

  it("leaves your own mail where it is when a conversation moves, unless to Trash", async () => {
    const sent = message({ parentFolderId: "sent" });
    expect(await movedTo(sent, { addLabelIds: ["folder:work"] }, true)).toBeUndefined();
    expect(await movedTo(sent, { addLabelIds: ["folder:work"] })).toBe("work");
    expect(await movedTo(sent, { addLabelIds: ["TRASH"] }, true)).toBe("bin");
  });

  it("moves nothing already there", async () => {
    expect(await writes(message(), { addLabelIds: ["INBOX"], removeLabelIds: ["INBOX"] })).toEqual(
      [],
    );
  });

  it("archives out of the Inbox or a folder, only when it is the one removed", async () => {
    expect(await movedTo(message(), { removeLabelIds: ["INBOX"] })).toBe("archive");
    const filed = message({ parentFolderId: "work" });
    expect(await movedTo(filed, { removeLabelIds: ["folder:work"] })).toBe("archive");
    expect(await movedTo(filed, { removeLabelIds: ["INBOX", "folder:home"] })).toBeUndefined();
  });

  it.each([
    ["bin", "TRASH"],
    ["junk", "SPAM"],
    ["archive", "ARCHIVE"],
  ])("puts mail leaving %s back in Drafts, Sent or the Inbox", async (parentFolderId, label) => {
    const change = { removeLabelIds: [label] };
    const theirs = { emailAddress: { address: "bob@example.com" } };
    expect(await movedTo(message({ parentFolderId, isDraft: true }), change)).toBe("drafts");
    expect(await movedTo(message({ parentFolderId }), change)).toBe("sent");
    if (label !== "SPAM")
      expect(await movedTo(message({ parentFolderId, from: theirs }), change)).toBe("inbox");
  });

  it("takes nothing out of Sent, Drafts or Scheduled by removing their label", async () => {
    for (const [parentFolderId, label] of [
      ["sent", "SENT"],
      ["drafts", "DRAFT"],
      ["later", "SNOOZED"],
    ])
      expect(await writes(message({ parentFolderId }), { removeLabelIds: [label!] })).toEqual([]);
  });
});

describe("Writing a label change to a message's properties", () => {
  it("writes only what differs from the message", async () => {
    const plain = message({ isRead: true, importance: "normal" });
    const marked = message({
      isRead: false,
      importance: "high",
      flag: { flagStatus: "flagged" },
    });
    const flags = ["UNREAD", "STARRED", "IMPORTANT"];
    expect(await patchOf(plain, { addLabelIds: flags })).toEqual({
      isRead: false,
      flag: { flagStatus: "flagged" },
      importance: "high",
    });
    expect(await patchOf(marked, { removeLabelIds: flags })).toEqual({
      isRead: true,
      flag: { flagStatus: "notFlagged" },
      importance: "normal",
    });
    expect(await writes(plain, { removeLabelIds: flags })).toEqual([]);
    expect(await writes(marked, { addLabelIds: flags })).toEqual([]);
  });

  it("keeps the categories a change doesn't name", async () => {
    const tagged = message({ categories: ["Red", "Blue"] });
    expect(
      await patchOf(tagged, {
        addLabelIds: ["category:Green", "category:Red"],
        removeLabelIds: ["category:Blue", "category:Gone"],
      }),
    ).toEqual({ categories: ["Red", "Green"] });
    expect(await writes(tagged, { addLabelIds: ["category:Red"] })).toEqual([]);
  });
});

describe("Editing a label", () => {
  const color = { backgroundColor: "#e74856", textColor: "#ffffff" };

  it("recolors a category in place", async () => {
    state.categories = [{ id: "c1", displayName: "Trip", color: "preset7" }];
    await Effect.runPromise(updateLabel(ME, { labelId: "category:Trip", name: "Trip", color }));
    expect(state.requests).toEqual([
      ["PATCH", "/me/outlook/masterCategories/c1", { color: "preset0" }],
    ]);
  });

  it("replaces a renamed category and its nested ones, reusing any that exist", async () => {
    state.categories = [
      { id: "c1", displayName: "Trip", color: "preset7" },
      { id: "c2", displayName: "Trip/Rome", color: "preset1" },
      { id: "c3", displayName: "Travel/Rome", color: "preset2" },
    ];
    state.messages = [{ id: "m", categories: ["Trip", "Red"] }];
    await Effect.runPromise(updateLabel(ME, { labelId: "category:Trip", name: "Travel", color }));
    expect(state.requests).toEqual([
      ["POST", "/me/outlook/masterCategories", { displayName: "Travel", color: "preset0" }],
      ["PATCH", "/me/messages/m", { categories: ["Red", "Travel"] }],
      ["DELETE", "/me/outlook/masterCategories/c1", undefined],
      ["PATCH", "/me/messages/m", { categories: ["Trip", "Red", "Travel/Rome"] }],
      ["DELETE", "/me/outlook/masterCategories/c2", undefined],
    ]);
    expect(state.relabelled).toEqual([
      "category:Trip > category:Travel",
      "category:Trip/Rome > category:Travel/Rome",
    ]);
  });

  it("moves, then renames a folder, following the ids Outlook gave its subfolders", async () => {
    state.after = {
      ...mailbox,
      folders: [folder("moved", "Home/Job"), folder("plans-2", "Home/Job/Plans")],
    };
    await Effect.runPromise(updateLabel(ME, { labelId: "folder:work", name: "Home/Job" }));
    expect(state.requests).toEqual([
      ["POST", "/me/mailFolders/work/move", { destinationId: "home" }],
      ["PATCH", "/me/mailFolders/moved", { displayName: "Job" }],
    ]);
    expect(state.relabelled).toEqual([
      "folder:work > folder:moved",
      "folder:plans > folder:plans-2",
    ]);
  });

  it("only moves or only renames when that is all that changed", async () => {
    await Effect.runPromise(updateLabel(ME, { labelId: "folder:plans", name: "Plans" }));
    await Effect.runPromise(updateLabel(ME, { labelId: "folder:plans", name: "Work/Ideas" }));
    await Effect.runPromise(updateLabel(ME, { labelId: "folder:work", color }));
    expect(state.requests).toEqual([
      ["POST", "/me/mailFolders/plans/move", { destinationId: "msgfolderroot" }],
      ["PATCH", "/me/mailFolders/plans", { displayName: "Ideas" }],
    ]);
  });

  it("changes nothing for a label that is gone, built in or bound for a missing parent", async () => {
    for (const [edit, error] of [
      [{ labelId: "category:Gone", color }, "isn't in Outlook anymore"],
      [{ labelId: "folder:gone", name: "X" }, "isn't in Outlook anymore"],
      [{ labelId: "INBOX", name: "X" }, "can't be renamed"],
      [{ labelId: "folder:work", name: "Nowhere/Work" }, "no folder Nowhere"],
    ] as const)
      await expect(Effect.runPromise(updateLabel(ME, edit))).rejects.toThrow(error);
    expect(state.requests).toEqual([]);
  });
});
