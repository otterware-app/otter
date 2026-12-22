import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ImapClient, ImapFolder, SpecialUse } from "../../protocols/index.ts";
import type { LabelChange } from "../provider.ts";
import { ensureFolder, Folders } from "./folders.ts";
import { planMoves } from "./move-plan.ts";

vi.mock("@otter/runtime/connections/account-store", () => ({
  getAccount: () => Effect.succeed({ email: "Ann@example.test", sendAs: ["sales@example.test"] }),
}));
let origins: Record<string, string> = {};
let sender = "bob@example.test";
vi.mock("../../storage/mail-store.ts", () => ({
  getKv: () => Effect.sync(() => JSON.stringify(origins)),
  getMessageSender: () => Effect.sync(() => sender),
}));
vi.mock("./folders.ts", async (original) => ({
  ...(await original<typeof import("./folders.ts")>()),
  ensureFolder: vi.fn(),
}));

const folder = (path: string, specialUse: SpecialUse | null = null): ImapFolder => ({
  path,
  name: path,
  delimiter: "/",
  flags: [],
  specialUse,
  selectable: true,
});
const withoutArchive = [
  folder("INBOX"),
  folder("Sent", "\\Sent"),
  folder("Drafts", "\\Drafts"),
  folder("Trash", "\\Trash"),
  folder("Junk", "\\Junk"),
  folder("Work"),
  folder("Family"),
];
const all = [...withoutArchive, folder("Archive", "\\Archive")];
const created = (path: string) => ({
  path,
  delimiter: "/",
  role: null,
  labelId: path,
  name: path,
});

async function plan(
  paths: string[],
  change: LabelChange,
  { thread = true, list = all }: { thread?: boolean; list?: ImapFolder[] } = {},
) {
  const rows = paths.map((path, i) => ({
    id: `7:${i + 1}:${path}`,
    labelIds: [],
  }));
  const moves = await Effect.runPromise(
    planMoves({
      accountId: "ann",
      client: {} as ImapClient,
      folders: new Folders(list),
      rows,
      change,
      wholeThread: thread,
    }),
  );
  return [...moves].map(([id, dest]) => `${id.split(":").slice(1).join(":")} > ${dest.path}`);
}

beforeEach(() => {
  origins = {};
  sender = "bob@example.test";
  vi.mocked(ensureFolder)
    .mockReset()
    .mockImplementation((_account, _client, role, name) =>
      Effect.succeed(new Folders(all).withRole(role) ?? created(name)),
    );
});

describe("Choosing which messages move, and where", () => {
  it("files a conversation's received mail, leaving replies, drafts, Trash and Junk in place", async () => {
    expect(
      await plan(["INBOX", "Sent", "Drafts", "Trash", "Junk", "Family", "Work"], {
        addLabelIds: ["Work"],
        removeLabelIds: ["INBOX"],
      }),
    ).toEqual(["1:INBOX > Work", "6:Family > Work"]);
  });

  it("takes out of Sent, Trash or Junk what the change removes from there", async () => {
    expect(
      await plan(["Sent", "Trash", "INBOX"], {
        addLabelIds: ["Work"],
        removeLabelIds: ["TRASH"],
      }),
    ).toEqual(["2:Trash > Work", "3:INBOX > Work"]);
  });

  it("files a conversation of only sent mail, but never its draft", async () => {
    expect(await plan(["Sent", "Drafts"], { addLabelIds: ["Work"] })).toEqual(["1:Sent > Work"]);
    expect(await plan(["Drafts"], { addLabelIds: ["Work"] })).toEqual([]);
  });

  it("trashes the whole conversation, drafts included, except what is already in Trash", async () => {
    expect(await plan(["INBOX", "Sent", "Drafts", "Trash"], { addLabelIds: ["TRASH"] })).toEqual([
      "1:INBOX > Trash",
      "2:Sent > Trash",
      "3:Drafts > Trash",
    ]);
  });

  it("moves exactly the one message asked for, whatever folder it is in", async () => {
    for (const path of ["Sent", "Drafts", "Trash", "Junk"])
      expect(await plan([path], { addLabelIds: ["Work"] }, { thread: false })).toEqual([
        `1:${path} > Work`,
      ]);
    expect(await plan(["Work"], { addLabelIds: ["Work"] }, { thread: false })).toEqual([]);
  });

  it("junks the messages in the list being acted on, else only the last", async () => {
    expect(
      await plan(["INBOX", "Work", "INBOX"], { addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] }),
    ).toEqual(["1:INBOX > Junk", "3:INBOX > Junk"]);
    expect(await plan(["INBOX", "Work", "Sent"], { addLabelIds: ["SPAM"] })).toEqual([
      "2:Work > Junk",
    ]);
  });

  it("takes only what is in Junk out of it", async () => {
    expect(
      await plan(["INBOX", "Junk", "Work"], { addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] }),
    ).toEqual(["2:Junk > INBOX"]);
  });

  it("archives only from the folders the change removes", async () => {
    expect(await plan(["INBOX", "Sent", "Work", "Family"], { removeLabelIds: ["INBOX"] })).toEqual([
      "1:INBOX > Archive",
    ]);
    expect(
      await plan(["INBOX", "Sent", "Work", "Family"], { removeLabelIds: ["Work", "INBOX"] }),
    ).toEqual(["1:INBOX > Archive", "3:Work > Archive"]);
  });

  it("asks for a missing Trash, Junk or Archive by the name to create it with", async () => {
    for (const [change, role, name] of [
      [{ addLabelIds: ["TRASH"] }, "TRASH", "Trash"],
      [{ addLabelIds: ["SPAM"] }, "SPAM", "Junk"],
      [{ addLabelIds: ["ARCHIVE"] }, "ARCHIVE", "Archive"],
      [{ removeLabelIds: ["INBOX"] }, "ARCHIVE", "Archive"],
    ] as const) {
      await plan(["INBOX"], change as unknown as LabelChange, { list: withoutArchive });
      expect(ensureFolder).toHaveBeenLastCalledWith("ann", expect.anything(), role, name);
    }
  });

  it("puts trashed mail back where it came from, else Sent for your own and Inbox for the rest", async () => {
    origins = { "7:1:Trash": "Work", "7:2:Trash": "Deleted folder" };
    const change = { removeLabelIds: ["TRASH"] };
    expect(await plan(["Trash", "Trash", "INBOX", "Junk"], change)).toEqual([
      "1:Trash > Work",
      "2:Trash > INBOX",
    ]);
    for (sender of ["ann@EXAMPLE.test", "sales@example.test"])
      expect(await plan(["Trash", "Trash"], change)).toEqual(["1:Trash > Work", "2:Trash > Sent"]);
  });

  it("ignores where mail was trashed from when it leaves Junk or Archive", async () => {
    origins = { "7:1:Junk": "Work", "7:2:Archive": "Work" };
    expect(await plan(["Junk", "Archive"], { removeLabelIds: ["SPAM", "ARCHIVE"] })).toEqual([
      "1:Junk > INBOX",
      "2:Archive > INBOX",
    ]);
  });

  it("moves nothing for a flag or a folder that is not there", async () => {
    expect(await plan(["INBOX"], { addLabelIds: ["STARRED"], removeLabelIds: ["UNREAD"] })).toEqual(
      [],
    );
    expect(await plan(["INBOX"], { addLabelIds: ["Nowhere"] })).toEqual([]);
    expect(ensureFolder).not.toHaveBeenCalled();
  });

  it("moves into the first folder named when a change names several", async () => {
    expect(await plan(["INBOX"], { addLabelIds: ["STARRED", "Family", "TRASH"] })).toEqual([
      "1:INBOX > Family",
    ]);
  });
});
