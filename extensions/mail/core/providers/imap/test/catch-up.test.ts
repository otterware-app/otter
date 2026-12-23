import { MaxOpsBeforeYield } from "effect/Scheduler";
import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type {
  FetchedMessage,
  ImapClient,
  ImapFolder,
  SearchCriteria,
  SelectedMailbox,
} from "../../../protocols/index.ts";
import * as pending from "../../../storage/pending-label-writes.ts";
import * as store from "../../../storage/mail-store.ts";
import { SyncCancelled, type SyncContext } from "../../provider.ts";
import { Folders } from "../folders.ts";
import { syncImap } from "../sync.ts";
import { useNodePlatform } from "./node-platform.ts";

const FIRST_VALIDITY = 7;

class Server {
  validity = FIRST_VALIDITY;
  uidNext = 1;
  modseq = 1n;
  readonly mail = new Map<number, { flags: string[]; modseq: bigint }>();
  readonly expunged: { uid: number; modseq: bigint }[] = [];
  readonly calls: string[] = [];

  constructor(readonly extension: "none" | "CONDSTORE" | "QRESYNC") {}

  deliver(...flags: string[]): number {
    this.mail.set(this.uidNext, { flags, modseq: ++this.modseq });
    return this.uidNext++;
  }

  flag(uid: number, ...flags: string[]) {
    this.mail.set(uid, { flags, modseq: ++this.modseq });
  }

  expunge(uid: number) {
    this.mail.delete(uid);
    this.expunged.push({ uid, modseq: ++this.modseq });
  }

  private fetched(keep: (uid: number, modseq: bigint) => boolean): FetchedMessage[] {
    return [...this.mail]
      .filter(([uid, message]) => keep(uid, message.modseq))
      .map(([uid, { flags }], i) => ({ seq: i + 1, uid, flags: [...flags] }));
  }

  readonly client = {
    mailbox: null,
    enabled: { has: (name: string) => name === this.extension },
    status: () =>
      Effect.succeed({
        messages: this.mail.size,
        uidNext: this.uidNext,
        uidValidity: this.validity,
        unseen: [...this.mail.values()].filter(({ flags }) => !flags.includes("\\Seen")).length,
        highestModseq: this.extension === "none" ? null : this.modseq,
      }),
    select: (path: string, { qresync }: { qresync?: { modseq: bigint } } = {}) =>
      Effect.sync((): SelectedMailbox => {
        const since = this.extension === "QRESYNC" ? qresync?.modseq : undefined;
        return {
          path,
          readOnly: false,
          exists: this.mail.size,
          uidValidity: this.validity,
          uidNext: this.uidNext,
          highestModseq: this.extension === "none" ? null : this.modseq,
          flags: [],
          permanentFlags: [],
          vanished:
            since === undefined
              ? []
              : this.expunged.filter((e) => e.modseq > since).map(({ uid }) => [uid, uid]),
          changed: since === undefined ? [] : this.fetched((_uid, modseq) => modseq > since),
        };
      }),
    fetch: (
      uids: number[] | string,
      _query: unknown,
      { changedSince }: { changedSince?: bigint } = {},
    ) =>
      Effect.sync(() => {
        this.calls.push(`fetch ${String(uids)}${changedSince ? ` since ${changedSince}` : ""}`);
        if (typeof uids === "string")
          return this.fetched((_uid, modseq) => modseq > (changedSince ?? 0n));
        return this.fetched((uid) => uids.includes(uid));
      }),
    search: ({ uids, deleted }: SearchCriteria) =>
      Effect.sync(() => {
        this.calls.push(`search ${deleted ? "deleted" : String(uids ?? "all")}`);
        const [from = 1, to = "*"] = String(uids ?? "1:*").split(":");
        const listed = [...this.mail.keys()].filter(
          (uid) =>
            uid >= Number(from) &&
            (to === "*" || uid <= Number(to)) &&
            (deleted === undefined || deleted === this.mail.get(uid)!.flags.includes("\\Deleted")),
        );
        const lastUid = Math.max(0, ...this.mail.keys());
        const openRangeNamesLastMessage = to === "*" && uids !== undefined && lastUid > 0;
        return listed.length === 0 && openRangeNamesLastMessage ? [lastUid] : listed;
      }),
  };
}

let server: Server;
vi.mock("../connection.ts", async (original) => ({
  ...(await original<typeof import("../connection.ts")>()),
  useImapClient: (_account: string, use: (client: unknown) => unknown) => use(server.client),
  inFolder: (
    _account: string,
    path: string,
    use: (client: unknown, mailbox: unknown) => Effect.Effect<unknown, Error>,
  ) => server.client.select(path).pipe(Effect.flatMap((box) => use(server.client, box))),
}));
const folder: ImapFolder = {
  path: "INBOX",
  name: "INBOX",
  delimiter: "/",
  flags: [],
  specialUse: null,
  selectable: true,
};
vi.mock("../folders.ts", async (original) => ({
  ...(await original<typeof import("../folders.ts")>()),
  listFolders: (_account: string, _client: ImapClient) => Effect.sync(() => new Folders([folder])),
}));

useNodePlatform();
let account = "";
let accounts = 0;
const newMail = vi.fn<SyncContext["newMail"]>(() => Effect.void);
const sync = async () => {
  newMail.mockClear();
  server.calls.length = 0;
  await Effect.runPromise(
    syncImap(account, {
      update() {},
      bumpRevision() {},
      assertActive() {},
      newMail,
    }),
  );
};

const uidOf = (id: string) => Number(id.split(":")[1]);
const cached = async () =>
  Object.fromEntries(
    await Promise.all(
      (await Effect.runPromise(store.getMessageIdsWithPrefix(account, `${FIRST_VALIDITY}:`)))
        .sort((a, b) => uidOf(a) - uidOf(b))
        .map(
          async (id) =>
            [
              uidOf(id),
              (await Effect.runPromise(store.getMessageLabelIds(account, id)))!.toSorted(),
            ] as const,
        ),
    ),
  );
const announced = () =>
  newMail.mock.calls.flatMap(([messages]) => messages.map((m) => uidOf(m.id)));

beforeEach(() => {
  account = `ann${++accounts}@example.test`;
});

describe.each(["none", "CONDSTORE", "QRESYNC"] as const)(
  "Catching a folder up, server extension: %s",
  (extension) => {
    beforeEach(async () => {
      server = new Server(extension);
      for (let i = 0; i < 4; i++) server.deliver();
      await sync();
      expect(await cached()).toEqual({
        1: ["INBOX", "UNREAD"],
        2: ["INBOX", "UNREAD"],
        3: ["INBOX", "UNREAD"],
        4: ["INBOX", "UNREAD"],
      });
    });

    it("applies flags, expunges and arrivals together, and announces only the arrivals", async () => {
      server.flag(1, "\\Seen", "\\Flagged");
      server.expunge(3);
      server.deliver("\\Seen");
      server.deliver();
      await sync();
      expect(await cached()).toEqual({
        1: ["INBOX", "STARRED"],
        2: ["INBOX", "UNREAD"],
        4: ["INBOX", "UNREAD"],
        5: ["INBOX"],
        6: ["INBOX", "UNREAD"],
      });
      expect(announced()).toEqual([5, 6]);
    });

    it("hides a message marked \\Deleted, though the folder still counts it", async () => {
      server.flag(2, "\\Deleted");
      server.flag(3, "\\Seen");
      await sync();
      expect(Object.keys(await cached())).toEqual(["1", "3", "4"]);
      await sync();
      expect(Object.keys(await cached())).toEqual(["1", "3", "4"]);
    });

    it("notices an expunge that a message marked \\Deleted makes up for in the count", async () => {
      server.flag(2, "\\Deleted");
      server.expunge(3);
      server.deliver();
      await sync();
      expect(Object.keys(await cached())).toEqual(["1", "4", "5"]);
      expect(announced()).toEqual([5]);
    });

    it("notices an expunge that a message the cache lost makes up for", async () => {
      await Effect.runPromise(
        store.applyHistoryChanges(account, [{ kind: "deleted", id: `${FIRST_VALIDITY}:3:INBOX` }]),
      );
      server.flag(1, "\\Deleted");
      server.expunge(2);
      await sync();
      expect(Object.keys(await cached())).toEqual(["3", "4"]);
    });

    it("notices an expunge that a message no longer marked \\Deleted makes up for", async () => {
      server.flag(1, "\\Deleted");
      server.flag(2, "\\Deleted");
      await sync();
      server.flag(1);
      server.expunge(3);
      await sync();
      expect(Object.keys(await cached())).toEqual(["1", "4"]);
    });

    it("never lists the whole folder when the count adds up", async () => {
      server.flag(1, "\\Seen");
      server.deliver();
      await sync();
      server.deliver();
      server.flag(3, "\\Seen");
      const listings = server.calls.filter((call) => call === "search all");
      await sync();
      expect([...listings, ...server.calls]).not.toContain("search all");
      server.calls.length = 0;
      await sync();
      expect(server.calls).toEqual([]);
    });

    it("fetches older mail the cache lost, without announcing it", async () => {
      await Effect.runPromise(
        store.applyHistoryChanges(account, [{ kind: "deleted", id: `${FIRST_VALIDITY}:2:INBOX` }]),
      );
      server.flag(1, "\\Seen");
      await sync();
      expect(Object.keys(await cached())).toEqual(["1", "2", "3", "4"]);
      expect(announced()).toEqual([]);
    });

    it("does not take the last message, which an open UID range always names, for a new one", async () => {
      server.flag(1, "\\Seen");
      await sync();
      expect(server.calls.filter((call) => /^fetch \d+$/.test(call))).toEqual([]);
      expect(announced()).toEqual([]);
    });

    it("starts the next catch-up from where this one ended", async () => {
      server.deliver();
      await sync();
      server.deliver();
      await sync();
      expect(announced()).toEqual([6]);
      expect(server.calls).toContain("search 6:*");
    });
  },
);

it("leaves the cache's flags alone while label changes are still on their way out", async () => {
  server = new Server("none");
  server.deliver();
  await sync();
  const writes = vi.spyOn(pending, "hasPendingLabelWrites").mockReturnValue(true);
  server.flag(1, "\\Seen");
  server.deliver();
  await sync();
  expect(await cached()).toEqual({ 1: ["INBOX", "UNREAD"], 2: ["INBOX", "UNREAD"] });
  writes.mockRestore();
});

it.each([
  [["\\Deleted", "\\Deleted"], 3, ["1", "4"]],
  [["\\Deleted"], 2, ["1", "3", "4"]],
])(
  "notices what replaced an expunged message while label changes are on their way out: %j",
  async (flags, expunged, left) => {
    server = new Server("none");
    for (let i = 0; i < 4; i++) server.deliver(...flags.slice(i, i + 1));
    await sync();
    const writes = vi.spyOn(pending, "hasPendingLabelWrites").mockReturnValue(true);
    server.flag(1);
    server.expunge(expunged);
    await sync();
    expect(Object.keys(await cached())).toEqual(left);
    writes.mockRestore();
  },
);

it("keeps unfamiliar cursor fields and valid folders when another cursor is unreadable", async () => {
  server = new Server("none");
  server.deliver();
  await sync();
  const key = `imapSync:${account}`;
  await Effect.runPromise(
    store.setKv(
      key,
      JSON.stringify({
        INBOX: {
          uidValidity: FIRST_VALIDITY,
          uidNext: 2,
          below: 0,
          label: "INBOX",
          extra: "preserved",
        },
        broken: null,
      }),
    ),
  );
  server.deliver();
  await sync();
  expect(announced()).toEqual([2]);
  expect(await Effect.runPromise(store.getKv(key))).toContain('"extra":"preserved"');
});

it("reports retirement before saving the cursor as a failure", async () => {
  server = new Server("none");
  server.deliver();
  let active = true;
  const retired = new SyncCancelled(account);
  const result = await Effect.runPromise(
    Effect.result(
      syncImap(account, {
        update(status) {
          if (status.synced === 1) active = false;
        },
        bumpRevision() {},
        assertActive() {
          if (!active) throw retired;
        },
        newMail,
      }),
    ),
  );
  expect(result).toMatchObject({ _tag: "Failure", failure: retired });
});

it("finishes a UIDVALIDITY reset before the mailbox can be replaced", async () => {
  server = new Server("none");
  server.deliver();
  await sync();
  server.validity++;
  server.deliver();
  const original = store.getMessageIdsWithPrefix;
  const [id] = await Effect.runPromise(original(account, FIRST_VALIDITY + ":"));
  let replacement: Promise<void> | undefined;
  let active = true;
  const read = vi.spyOn(store, "getMessageIdsWithPrefix").mockImplementation((accountId, prefix) =>
    Effect.gen(function* () {
      const ids = yield* original(accountId, prefix);
      if (prefix === FIRST_VALIDITY + ":") {
        queueMicrotask(() => {
          active = false;
          replacement = Effect.runPromise(
            store.upsertMessages(account, [
              {
                id: id!,
                threadId: "replacement",
                subject: "Replacement",
                date: 1,
                fromEmail: "a@example.test",
                fromName: "A",
                to: account,
                snippet: "",
                unread: false,
                starred: false,
                hasAttachments: false,
                labelIds: ["INBOX", "replacement"],
              },
            ]),
          );
        });
        for (let i = 0; i < 100; i++) yield* Effect.sync(() => undefined);
      }
      return ids;
    }),
  );
  try {
    await Effect.runPromiseExit(
      syncImap(account, {
        update() {},
        bumpRevision() {},
        assertActive() {
          if (!active) throw new Error("retired");
        },
        newMail,
      }).pipe(Effect.provideService(MaxOpsBeforeYield, 20)),
    );
    expect(active).toBe(false);
    await replacement;
    expect(await Effect.runPromise(store.getMessageLabelIds(account, id!))).toContain(
      "replacement",
    );
  } finally {
    read.mockRestore();
  }
});
