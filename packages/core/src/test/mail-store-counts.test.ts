import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Platform, SqlDatabase } from "@otter/runtime/platform";
import type { MailLabel, MessageSummary } from "@otter/contracts/mail-model";

const LABELS = [
  "INBOX",
  "UNREAD",
  "STARRED",
  "SPAM",
  "TRASH",
  "DRAFT",
  "SENT",
  "Label_1",
  "Label_2",
];

let database: DatabaseSync;
let store: typeof import("@otter/extension-mail/core/storage/mail-store");

/** mulberry32: the same changes on every run. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const row = (id: string, labelIds: string[]): MessageSummary => ({
  id,
  threadId: id,
  subject: id,
  fromEmail: "them@example.com",
  fromName: "Them",
  to: "me@example.com",
  snippet: "",
  date: 1,
  unread: labelIds.includes("UNREAD"),
  starred: labelIds.includes("STARRED"),
  labelIds,
  hasAttachments: false,
});

beforeEach(async () => {
  vi.resetModules();
  database = new DatabaseSync(":memory:");
  const { setPlatform } = await import("@otter/runtime/platform");
  setPlatform({
    database: () => database as unknown as SqlDatabase,
    broadcast: () => {},
    onResume: () => () => {},
    log: () => {},
  } as unknown as Platform);
  store = await import("@otter/extension-mail/core/storage/mail-store");
});
afterEach(() => database.close());

async function expectExact(labelIds = LABELS) {
  const kept = new Map((await Effect.runPromise(store.getLabels("me"))).map((l) => [l.id, l]));
  for (const id of labelIds) {
    const { total, unread } = await Effect.runPromise(store.countLabel("me", id));
    expect({ id, total: kept.get(id)?.total, unread: kept.get(id)?.unread }).toEqual({
      id,
      total,
      unread,
    });
  }
}

it("keeps every label's counts exact through many mixed changes", async () => {
  const rand = random(7);
  const pick = <T>(items: T[]) => items[Math.floor(rand() * items.length)]!;
  const someLabels = () => LABELS.filter(() => rand() < 0.3);
  const ids = Array.from({ length: 40 }, (_, i) => `m${i}`);

  await Effect.runPromise(
    store.upsertMessages(
      "me",
      ids.slice(0, 30).map((id) => row(id, someLabels())),
    ),
  );
  await Effect.runPromise(
    store.upsertLabels(
      "me",
      LABELS.map((id): MailLabel => ({ id, name: id, type: "system" })),
    ),
  );
  await Effect.runPromise(store.recountLabels("me", LABELS));
  await expectExact();

  for (let step = 0; step < 600; step++) {
    const kind = pick(["history", "label", "delete", "upsert", "rename"]);
    if (kind === "history") {
      const ops: import("@otter/extension-mail/core/storage/mail-store").HistoryOp[] = Array.from(
        { length: 1 + Math.floor(rand() * 6) },
        () => {
          const id = pick(ids);
          const what = pick(["labelsAdded", "labelsRemoved", "deleted"] as const);
          return what === "deleted"
            ? { kind: what, id }
            : { kind: what, id, labelIds: someLabels() };
        },
      );
      await Effect.runPromise(store.applyHistoryChanges("me", ops));
    } else if (kind === "label") {
      await Effect.runPromise(store.applyLabelChange("me", pick(ids), someLabels(), someLabels()));
    } else if (kind === "delete") {
      await Effect.runPromise(store.deleteMessage("me", pick(ids)));
    } else if (kind === "upsert") {
      const batch = Array.from({ length: 1 + Math.floor(rand() * 4) }, () =>
        row(pick(ids), someLabels()),
      );
      await Effect.runPromise(store.upsertMessages("me", batch, { counted: true }));
    } else {
      await Effect.runPromise(store.renameMessage("me", pick(ids), pick(ids), someLabels()));
    }
    await expectExact();
  }
});

it("counts a label whole when it has no counts yet", async () => {
  await Effect.runPromise(
    store.upsertMessages("me", [row("a", ["INBOX", "UNREAD"]), row("b", ["INBOX"])]),
  );
  await Effect.runPromise(
    store.upsertLabels("me", [{ id: "INBOX", name: "INBOX", type: "system" }]),
  );
  await Effect.runPromise(store.applyLabelChange("me", "b", ["UNREAD"], []));
  await expectExact(["INBOX"]);
  expect((await Effect.runPromise(store.getLabels("me")))[0]).toMatchObject({
    total: 2,
    unread: 2,
  });
});

it("moves the server's counts by what changes here, while the mailbox is still filling", async () => {
  await Effect.runPromise(
    store.upsertLabels("me", [
      { id: "INBOX", name: "INBOX", type: "system", total: 500, unread: 40 },
    ]),
  );
  await Effect.runPromise(store.upsertMessages("me", [row("old", ["INBOX", "UNREAD"])]));
  expect((await Effect.runPromise(store.getLabels("me")))[0]).toMatchObject({
    total: 500,
    unread: 40,
  });
  await Effect.runPromise(
    store.upsertMessages("me", [row("new", ["INBOX", "UNREAD"])], { counted: true }),
  );
  expect((await Effect.runPromise(store.getLabels("me")))[0]).toMatchObject({
    total: 501,
    unread: 41,
  });
  await Effect.runPromise(
    store.applyHistoryChanges("me", [{ kind: "labelsAdded", id: "old", labelIds: ["TRASH"] }]),
  );
  expect((await Effect.runPromise(store.getLabels("me")))[0]).toMatchObject({
    total: 500,
    unread: 40,
  });
});

it("keeps an optimistic label change while applying older Gmail history", async () => {
  const { trackLabelWrite } =
    await import("@otter/extension-mail/core/storage/pending-label-writes");
  await Effect.runPromise(
    store.upsertLabels("me", [{ id: "INBOX", name: "INBOX", type: "system", total: 0, unread: 0 }]),
  );
  await Effect.runPromise(
    store.upsertMessages("me", [row("a", ["INBOX", "UNREAD"])], { counted: true }),
  );
  const archive = trackLabelWrite("me", ["a"], [], ["INBOX"]);
  await Effect.runPromise(store.applyLabelChange("me", "a", [], ["INBOX"]));
  try {
    await Effect.runPromise(
      store.applyHistoryChanges(
        "me",
        [{ kind: "labelsAdded", id: "a", labelIds: ["INBOX", "STARRED"] }],
        { keepPending: true },
      ),
    );
    expect((await Effect.runPromise(store.getMessageLabelIds("me", "a")))?.toSorted()).toEqual([
      "STARRED",
      "UNREAD",
    ]);
    expect((await Effect.runPromise(store.getLabels("me")))[0]).toMatchObject({
      total: 0,
      unread: 0,
    });
    await expectExact(["INBOX"]);
  } finally {
    archive.dropped();
  }
});

it("uses the unread flag for the inbox badge and supports excluded accounts", async () => {
  await Effect.runPromise(store.upsertMessages("me", [{ ...row("a", ["INBOX"]), unread: true }]));
  await Effect.runPromise(store.upsertMessages("other", [row("a", ["INBOX", "UNREAD"])]));
  expect(await Effect.runPromise(store.countInboxUnreadAll())).toBe(2);
  expect(await Effect.runPromise(store.countInboxUnreadAll(new Set(["other"])))).toBe(1);
});

it("rolls back the sync cursor when its replay checkpoint fails", async () => {
  await Effect.runPromise(store.setSyncState("me", { historyId: "100" }));
  database.exec(`
    CREATE TRIGGER fail_replay_checkpoint BEFORE INSERT ON kv
    WHEN NEW.key = 'replayFrom:me' BEGIN
      SELECT RAISE(ABORT, 'checkpoint failed');
    END;
  `);

  await expect(
    Effect.runPromise(
      store.setSyncCheckpoint(
        "me",
        { historyId: "200", fullSyncDone: true },
        { "fullSyncSeed:me": "", "replayFrom:me": "100" },
      ),
    ),
  ).rejects.toThrow("checkpoint failed");
  expect(await Effect.runPromise(store.getSyncState("me"))).toMatchObject({
    historyId: "100",
    fullSyncDone: false,
  });
  expect(await Effect.runPromise(store.getKv("fullSyncSeed:me"))).toBeNull();
});

it("keeps a replay cursor and its history position together under competing writes", async () => {
  const versions = Array.from({ length: 16 }, (_, i) => String(i));
  await Effect.runPromise(
    Effect.forEach(
      versions,
      (historyId) => store.setSyncCheckpoint("me", { historyId }, { "replayFrom:me": historyId }),
      { concurrency: "unbounded" },
    ),
  );
  const state = await Effect.runPromise(store.getSyncState("me"));
  expect(versions).toContain(state.historyId);
  expect(await Effect.runPromise(store.getKv("replayFrom:me"))).toBe(state.historyId);
});

it("serializes label edits with a deletion, including the thread index and counts", async () => {
  await Effect.runPromise(store.upsertMessages("me", [row("a", ["INBOX"])]));
  await Effect.runPromise(
    store.upsertLabels(
      "me",
      LABELS.map((id): MailLabel => ({ id, name: id, type: "system" })),
    ),
  );
  await Effect.runPromise(store.recountLabels("me", LABELS));
  await Effect.runPromise(
    Effect.all(
      [
        store.applyLabelChanges("me", [{ id: "a", add: ["UNREAD"], remove: [] }]),
        store.applyHistoryChanges("me", [{ kind: "deleted", id: "a" }]),
        store.applyLabelChange("me", "a", ["STARRED"], []),
      ],
      { concurrency: "unbounded" },
    ),
  );
  expect(await Effect.runPromise(store.getMessageLabelIds("me", "a"))).toBeNull();
  expect((await Effect.runPromise(store.getThreadsPage("me", "INBOX", 0, 10))).messages).toEqual(
    [],
  );
  await expectExact();
});
