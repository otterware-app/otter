import * as S from "effect/Schema";
import { recordKey } from "@otter/contracts/formats";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";

import * as Effect from "effect/Effect";
import type { ImapSettings } from "@otter/contracts";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";

import { searchMail } from "../../../operations/search.ts";
import { openImap } from "../../../protocols/imap/client.ts";
import { ImapClient, SmtpClient, SmtpError } from "../../../protocols/index.ts";
import { nodeConnect } from "../../../protocols/test/node-stream.ts";
import * as accounts from "@otter/runtime/connections/account-store";
import { setImapPassword } from "@otter/runtime/connections/imap-passwords";
import * as store from "../../../storage/mail-store.ts";
import type { MessageSummary } from "@otter/contracts/mail-model";
import { SendUncertain, type SyncContext } from "../../provider.ts";
import { imapProvider } from "../index.ts";
import { threadIdOf } from "../messages.ts";
import { connectionCount, resumeNow, useNodePlatform } from "./node-platform.ts";

const scope = Scope.makeUnsafe();
afterAll(() => Effect.runPromise(Scope.close(scope, Exit.void)));
const runProtocol = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Scope.provide(effect, scope));

useNodePlatform();
const provider = imapProvider;

let counter = 0;
function mail(opts: {
  subject: string;
  from?: string;
  to?: string;
  inReplyTo?: string;
  attachment?: boolean;
}): { id: string; raw: string } {
  const id = `<m${Date.now()}.${++counter}@example.com>`;
  const head = [
    `From: ${opts.from ?? "Bob <bob@example.com>"}`,
    `To: ${opts.to ?? "Me <me@example.com>"}`,
    `Subject: ${opts.subject}`,
    `Message-ID: ${id}`,
    `Date: ${new Date().toUTCString()}`,
    ...(opts.inReplyTo ? [`In-Reply-To: ${opts.inReplyTo}`, `References: ${opts.inReplyTo}`] : []),
    "MIME-Version: 1.0",
  ];
  const body = `Hello, this is ${opts.subject}.`;
  if (!opts.attachment) {
    return {
      id,
      raw: [...head, "Content-Type: text/plain; charset=utf-8", "", body, ""].join("\r\n"),
    };
  }
  const raw = [
    ...head,
    'Content-Type: multipart/mixed; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
    "--b",
    'Content-Type: application/octet-stream; name="data.bin"',
    'Content-Disposition: attachment; filename="data.bin"',
    "Content-Transfer-Encoding: base64",
    "",
    "AAECAw==",
    "--b--",
    "",
  ].join("\r\n");
  return { id, raw };
}

async function sync(accountId: string): Promise<MessageSummary[]> {
  const newMail: MessageSummary[] = [];
  const ctx: SyncContext = {
    update: () => {},
    bumpRevision: () => {},
    assertActive: () => {},
    newMail: (messages) => Effect.sync(() => void newMail.push(...messages)),
  };
  await Effect.runPromise(provider.sync(accountId, ctx));
  return newMail;
}

async function idsByHeader(accountId: string, header: string) {
  const ids = await Effect.runPromise(store.getMessageIdsWithPrefix(accountId, ""));
  return Effect.runPromise(
    Effect.filter(ids, (id) =>
      Effect.map(
        store.getStoredReplyHeaders(accountId, id),
        (row) => row.messageIdHeader === header,
      ),
    ),
  );
}
async function cachedByHeader(accountId: string, header: string) {
  const id = (await idsByHeader(accountId, header))[0];
  return id
    ? { id, labels: (await Effect.runPromise(store.getMessageLabelIds(accountId, id))) ?? [] }
    : null;
}

const pathOf = (id: string) => id.split(":").slice(2).join(":");

const waitFor = async <T>(check: () => T | undefined, ms = 15_000): Promise<T> => {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

export function providerScenario(
  server: () => { accountId: string; settings: ImapSettings; password: string; smtp: boolean },
) {
  let accountId: string;
  let seed: ImapClient;
  const a = mail({ subject: "Lunch?", attachment: true });
  const b = mail({ subject: "Re: Lunch?", from: "Me <me@example.com>", inReplyTo: a.id });
  const w1 = mail({ subject: "Report" });
  const w2 = mail({ subject: "Old report" });
  const c = mail({ subject: "Tickets" });
  const lunch = threadIdOf(undefined, null, a.id, "Lunch?")!;

  const serverSearch = async (path: string, header: string) => {
    await runProtocol(seed.select(path));
    return runProtocol(seed.search({ messageId: header, deleted: false }));
  };

  beforeAll(async () => {
    const { settings, password } = server();
    accountId = server().accountId;
    await Effect.runPromise(
      accounts.addAccount({
        id: accountId,
        email: accountId,
        name: "Me",
        provider: "imap",
        imap: settings,
      }),
    );
    await Effect.runPromise(setImapPassword(accountId, password));
    seed = await runProtocol(
      openImap({
        ...settings.imap,
        auth: { user: settings.username, pass: password },
        connect: nodeConnect,
      }),
    );
    for (const path of ["Sent", "Work"])
      await runProtocol(seed.createMailbox(path)).catch(() => {});
    await runProtocol(seed.append("INBOX", a.raw));
    await runProtocol(seed.append("Sent", b.raw, { flags: ["\\Seen"] }));
    await runProtocol(seed.append("Work", w1.raw, { flags: ["\\Seen"] }));
    await runProtocol(seed.append("Work", w2.raw, { flags: ["\\Seen"] }));
  });

  afterAll(async () => {
    if (seed) await runProtocol(seed.logout());
    await Effect.runPromise(provider.removeAccount(accountId));
  });

  it("isn't signed in without a password", () => {
    expect(provider.isSignedIn(accountId)).toBe(true);
    expect(provider.isSignedIn("nobody@example.com")).toBe(false);
  });

  it("syncs the mailbox: folders as labels, a conversation across INBOX and Sent", async () => {
    expect(await sync(accountId)).toEqual([]);
    expect((await Effect.runPromise(store.getSyncState(accountId))).fullSyncDone).toBe(true);

    const labels = await Effect.runPromise(store.getLabels(accountId));
    expect(labels.find((l) => l.id === "INBOX")).toMatchObject({
      type: "system",
      total: 1,
      unread: 1,
    });
    expect(labels.find((l) => l.id === "SENT")).toMatchObject({ type: "system" });
    expect(labels.find((l) => l.id === "Work")).toMatchObject({
      name: "Work",
      type: "user",
      total: 2,
    });

    const original = (await cachedByHeader(accountId, a.id))!;
    const reply = (await cachedByHeader(accountId, b.id))!;
    expect(original.labels.sort()).toEqual(["INBOX", "UNREAD"]);
    expect(reply.labels).toEqual(["SENT"]);
    const thread = await Effect.runPromise(store.getThreadMessages(accountId, lunch));
    expect(thread.map((m) => m.id).sort()).toEqual([original.id, reply.id].sort());
    const summary = thread.find((m) => m.id === original.id)!;
    expect(summary).toMatchObject({
      subject: "Lunch?",
      fromEmail: "bob@example.com",
      hasAttachments: true,
    });
    expect(summary.snippet).toBe("Hello, this is Lunch?.");
    expect((await cachedByHeader(accountId, w1.id))!.labels).toEqual(["Work"]);
  });

  it("reads a message and its attachment", async () => {
    const { id } = (await cachedByHeader(accountId, a.id))!;
    const detail = await Effect.runPromise(provider.getMessage(accountId, id));
    expect(detail.bodyText).toContain("Hello, this is Lunch?.");
    expect(detail.attachments).toMatchObject([{ id: "0", filename: "data.bin", size: 4 }]);
    expect([...(await Effect.runPromise(provider.fetchAttachment(accountId, id, "0")))]).toEqual([
      0, 1, 2, 3,
    ]);
    expect(await Effect.runPromise(provider.getReplyHeaders(accountId, id))).toEqual({
      messageIdHeader: a.id,
      referencesHeader: null,
    });
    expect((await Effect.runPromise(provider.getSummaries(accountId, [id])))[0]!.unread).toBe(true);
  });

  it("searches the local index with Gmail's operators", async () => {
    const subjects = async (q: string) =>
      (await Effect.runPromise(searchMail(q, [accountId]))).messages.map((m) => m.subject).sort();
    expect(await subjects("report")).toEqual(["Old report", "Report"]);
    expect(await subjects("in:inbox report")).toEqual([]);
    expect(await subjects("label:work old")).toEqual(["Old report"]);
    expect(await subjects("in:inbox")).toEqual(["Lunch?"]);
    expect(await subjects("is:unread has:attachment")).toEqual(["Lunch?"]);
    expect(await subjects("is:flagged")).toEqual(await subjects("is:starred"));
    expect(await subjects("from:bob -in:inbox")).toEqual(["Old report", "Report"]);
    expect(await subjects("in:sent lunch")).toEqual(["Re: Lunch?"]);
  });

  it("catches up with another device: flags, new mail, expunged mail", async () => {
    await runProtocol(seed.select("INBOX"));
    const [uid] = await runProtocol(seed.search({ messageId: a.id }));
    await runProtocol(seed.store([uid!], { add: ["\\Seen", "\\Flagged"] }));
    await runProtocol(seed.append("INBOX", c.raw));
    await runProtocol(seed.select("Work"));
    const [old] = await runProtocol(seed.search({ messageId: w2.id }));
    await runProtocol(seed.store([old!], { add: ["\\Deleted"] }));
    await runProtocol(seed.expunge([old!]));

    const added = await sync(accountId);
    expect(added.map((m) => m.subject)).toEqual(["Tickets"]);
    expect((await cachedByHeader(accountId, a.id))!.labels.sort()).toEqual(["INBOX", "STARRED"]);
    expect((await cachedByHeader(accountId, c.id))!.labels.sort()).toEqual(["INBOX", "UNREAD"]);
    expect(await cachedByHeader(accountId, w2.id)).toBeNull();
    expect(await sync(accountId)).toEqual([]);
  });

  it("counts a folder by the mail it shows, not mail marked deleted elsewhere", async () => {
    const inbox = (labels: { id: string }[]) => labels.find((l) => l.id === "INBOX");
    const marked = mail({ subject: "Deleted elsewhere" });
    await runProtocol(seed.append("INBOX", marked.raw, { flags: ["\\Deleted"] }));
    expect((await runProtocol(seed.status("INBOX"))).unseen).toBe(2);

    await sync(accountId);
    expect(await cachedByHeader(accountId, marked.id)).toBeNull();
    expect(await inbox(await Effect.runPromise(store.getLabels(accountId)))).toMatchObject({
      total: 2,
      unread: 1,
    });
    expect(await inbox(await Effect.runPromise(provider.listLabels(accountId)))).toMatchObject({
      total: 2,
      unread: 1,
    });

    await runProtocol(seed.select("INBOX"));
    const [uid] = await runProtocol(seed.search({ messageId: c.id }));
    await runProtocol(seed.store([uid!], { add: ["\\Seen"] }));
    expect((await runProtocol(seed.status("INBOX"))).unseen).toBe(1);
    await sync(accountId);
    expect(await inbox(await Effect.runPromise(store.getLabels(accountId)))).toMatchObject({
      total: 2,
      unread: 0,
    });

    await runProtocol(seed.store([uid!], { remove: ["\\Seen"] }));
    await runProtocol(seed.expunge());
    await sync(accountId);
    expect(await inbox(await Effect.runPromise(store.getLabels(accountId)))).toMatchObject({
      total: 2,
      unread: 1,
    });
  });

  it("keeps a stranger naming the conversation out of it, and junks only what's shown", async () => {
    const stranger = mail({ subject: "You won!", from: "Spam <spam@x.com>", inReplyTo: a.id });
    const lookalike = mail({ subject: "RE: lunch?", from: "Spam <spam@x.com>", inReplyTo: a.id });
    await runProtocol(seed.append("INBOX", stranger.raw));
    await runProtocol(seed.append("Work", lookalike.raw));
    await sync(accountId);
    const thread = async () =>
      (await Effect.runPromise(store.getThreadMessages(accountId, lunch))).map((m) => m.id);
    expect(await thread()).not.toContain((await cachedByHeader(accountId, stranger.id))!.id);
    expect(await thread()).toContain((await cachedByHeader(accountId, lookalike.id))!.id);

    await Effect.runPromise(
      provider.modifyThread(accountId, lunch, {
        addLabelIds: ["SPAM"],
        removeLabelIds: ["INBOX"],
      }),
    );
    expect(pathOf((await cachedByHeader(accountId, lookalike.id))!.id)).toBe("Work");
    expect(pathOf((await cachedByHeader(accountId, b.id))!.id)).toBe("Sent");
    const junked = (await cachedByHeader(accountId, a.id))!;
    expect(junked.labels).toContain("SPAM");
    await Effect.runPromise(
      provider.modifyThread(accountId, lunch, {
        addLabelIds: ["INBOX"],
        removeLabelIds: ["SPAM"],
      }),
    );
    expect(pathOf((await cachedByHeader(accountId, a.id))!.id)).toBe("INBOX");
    expect(pathOf((await cachedByHeader(accountId, lookalike.id))!.id)).toBe("Work");
    await Effect.runPromise(
      provider.deleteForever(accountId, [
        (await cachedByHeader(accountId, stranger.id))!.id,
        (await cachedByHeader(accountId, lookalike.id))!.id,
      ]),
    );
    await sync(accountId);
  });

  it("marks read and unread", async () => {
    const { id } = (await cachedByHeader(accountId, c.id))!;
    await Effect.runPromise(provider.modifyMessage(accountId, id, { removeLabelIds: ["UNREAD"] }));
    expect(
      await runProtocol(seed.select("INBOX")).then(() =>
        runProtocol(seed.search({ messageId: c.id, seen: true })),
      ),
    ).toHaveLength(1);
  });

  it("archives a conversation, leaving your reply in Sent", async () => {
    const threadId = lunch;
    await Effect.runPromise(
      provider.modifyThread(accountId, threadId, { removeLabelIds: ["INBOX"] }),
    );
    const original = (await cachedByHeader(accountId, a.id))!;
    expect(pathOf(original.id)).toBe("Archive");
    expect(original.labels.sort()).toEqual(["ARCHIVE", "STARRED"]);
    expect(pathOf((await cachedByHeader(accountId, b.id))!.id)).toBe("Sent");
    expect(await serverSearch("INBOX", a.id)).toEqual([]);
    expect(await serverSearch("Archive", a.id)).toHaveLength(1);
    expect(await Effect.runPromise(store.getThreadMessages(accountId, threadId))).toHaveLength(2);
    await sync(accountId);
    expect(pathOf((await cachedByHeader(accountId, a.id))!.id)).toBe("Archive");
    expect(
      (await Effect.runPromise(store.getLabels(accountId))).find((l) => l.id === "ARCHIVE"),
    ).toMatchObject({
      type: "system",
      total: 1,
    });
  });

  it("gives ARCHIVE to archived mail cached before the Archive had a label", async () => {
    const { id } = (await cachedByHeader(accountId, a.id))!;
    await Effect.runPromise(
      store.applyHistoryChanges(accountId, [{ kind: "labelsRemoved", id, labelIds: ["ARCHIVE"] }]),
    );
    const key = `imapSync:${accountId}`;
    const state: Record<string, Record<string, unknown>> = readState(
      JSON.parse((await Effect.runPromise(store.getKv(key)))!),
    );
    for (const folder of Object.values(state)) delete folder.label;
    await Effect.runPromise(store.setKv(key, JSON.stringify(state)));

    await sync(accountId);
    expect((await cachedByHeader(accountId, a.id))!.labels.sort()).toEqual(["ARCHIVE", "STARRED"]);
    expect((await cachedByHeader(accountId, b.id))!.labels).toEqual(["SENT"]);
  });

  it("moves to a folder, and back to the inbox", async () => {
    const threadId = lunch;
    await Effect.runPromise(provider.modifyThread(accountId, threadId, { addLabelIds: ["Work"] }));
    const moved = (await cachedByHeader(accountId, a.id))!;
    expect(pathOf(moved.id)).toBe("Work");
    expect(moved.labels.sort()).toEqual(["STARRED", "Work"]);
    expect(pathOf((await cachedByHeader(accountId, b.id))!.id)).toBe("Sent");

    await Effect.runPromise(
      provider.modifyMessage(accountId, moved.id, {
        addLabelIds: ["INBOX"],
        removeLabelIds: ["Work"],
      }),
    );
    expect(pathOf((await cachedByHeader(accountId, a.id))!.id)).toBe("INBOX");
    expect(await serverSearch("INBOX", a.id)).toHaveLength(1);
  });

  it("trashes a conversation and restores it where it was", async () => {
    const threadId = lunch;
    await Effect.runPromise(provider.trashThread(accountId, threadId));
    expect((await cachedByHeader(accountId, a.id))!.labels).toContain("TRASH");
    expect(pathOf((await cachedByHeader(accountId, b.id))!.id)).toBe(
      pathOf((await cachedByHeader(accountId, a.id))!.id),
    );
    const restored = await Effect.runPromise(provider.untrashThread(accountId, threadId));
    expect(restored.map((m) => pathOf(m.id)).sort()).toEqual(["INBOX", "Sent"]);
    expect(pathOf((await cachedByHeader(accountId, a.id))!.id)).toBe("INBOX");
    expect(pathOf((await cachedByHeader(accountId, b.id))!.id)).toBe("Sent");
  });

  it("deletes from the Inbox only what's in it, leaving your reply in Sent", async () => {
    const threadId = lunch;
    await Effect.runPromise(provider.trashThread(accountId, threadId, "INBOX"));
    expect((await cachedByHeader(accountId, a.id))!.labels).toContain("TRASH");
    expect(pathOf((await cachedByHeader(accountId, b.id))!.id)).toBe("Sent");
    await Effect.runPromise(provider.untrashThread(accountId, threadId));
    expect(pathOf((await cachedByHeader(accountId, a.id))!.id)).toBe("INBOX");
  });

  it("remembers where trashed mail came from across restarts", async () => {
    await Effect.runPromise(
      provider.trashMessage(accountId, (await cachedByHeader(accountId, w1.id))!.id),
    );
    const trashed = (await cachedByHeader(accountId, w1.id))!.id;
    expect(
      JSON.parse((await Effect.runPromise(store.getKv(`imapTrashedFrom:${accountId}`)))!),
    ).toEqual({ [trashed]: "Work" });
    const restored = await Effect.runPromise(provider.untrashMessage(accountId, trashed));
    expect(restored.map((m) => pathOf(m.id))).toEqual(["Work"]);
    expect(
      JSON.parse((await Effect.runPromise(store.getKv(`imapTrashedFrom:${accountId}`)))!),
    ).toEqual({});
  });

  it("deletes forever, and empties the trash", async () => {
    await Effect.runPromise(
      provider.trashMessage(accountId, (await cachedByHeader(accountId, c.id))!.id),
    );
    const trashed = (await cachedByHeader(accountId, c.id))!;
    const trash = pathOf(trashed.id);
    await Effect.runPromise(provider.deleteForever(accountId, [trashed.id]));
    expect(await serverSearch(trash, c.id)).toEqual([]);

    await Effect.runPromise(
      provider.trashMessage(accountId, (await cachedByHeader(accountId, w1.id))!.id),
    );
    const w1Id = (await cachedByHeader(accountId, w1.id))!.id;
    const deleted = await Effect.runPromise(provider.emptyFolder(accountId, "TRASH", [w1Id]));
    expect(deleted).toContain(w1Id);
    expect((await runProtocol(seed.status(trash))).messages).toBe(0);
  });

  it("saves drafts, replacing each version, and deletes them", async () => {
    const first = await Effect.runPromise(
      provider.saveDraft(accountId, {
        to: "ann@example.com",
        subject: "Draft",
        body: "One",
      }),
    );
    expect(first.messageId).toBeTruthy();
    expect(await Effect.runPromise(provider.getDraftVersion(accountId, first.draftId))).toBe(
      first.messageId,
    );
    const second = await Effect.runPromise(
      provider.saveDraft(accountId, {
        to: "ann@example.com",
        subject: "Draft",
        body: "Two",
        draftId: first.draftId,
        threadId: first.threadId,
      }),
    );
    expect(second.draftId).toBe(first.draftId);
    expect(await Effect.runPromise(provider.getReplyHeaders(accountId, second.messageId!))).toEqual(
      {
        messageIdHeader: first.draftId,
        referencesHeader: null,
      },
    );
    expect(second.messageId).not.toBe(first.messageId);
    expect(await Effect.runPromise(provider.getDraftVersion(accountId, first.draftId))).toBe(
      second.messageId,
    );
    expect(
      (await Effect.runPromise(provider.getMessage(accountId, second.messageId!))).bodyText,
    ).toContain("Two");

    await sync(accountId);
    const cached = (await cachedByHeader(accountId, first.draftId))!;
    expect(cached.labels).toContain("DRAFT");
    expect(await Effect.runPromise(provider.findDraftId(accountId, cached.id))).toBe(first.draftId);

    expect(await Effect.runPromise(provider.deleteDraft(accountId, first.draftId))).toEqual({
      messageId: second.messageId,
    });
    expect(await Effect.runPromise(provider.getDraftVersion(accountId, first.draftId))).toBeNull();
  });

  it("replaces and deletes draft versions the cache knows when search lags behind", async () => {
    const first = await Effect.runPromise(
      provider.saveDraft(accountId, { to: "", subject: "Lagging", body: "1" }),
    );
    await sync(accountId);
    const search = ImapClient.prototype.search;
    const lagging = vi.spyOn(ImapClient.prototype, "search").mockImplementation(function (
      this: ImapClient,
      criteria,
    ) {
      if (typeof criteria !== "string" && criteria.messageId) return Effect.succeed([]);
      return search.call(this, criteria);
    });
    try {
      const second = await Effect.runPromise(
        provider.saveDraft(accountId, {
          to: "",
          subject: "Lagging",
          body: "2",
          draftId: first.draftId,
        }),
      );
      await sync(accountId);
      expect(await Effect.runPromise(provider.getDraftVersion(accountId, first.draftId))).toBe(
        second.messageId,
      );
      await Effect.runPromise(provider.deleteDraft(accountId, first.draftId));
    } finally {
      lagging.mockRestore();
    }
    await runProtocol(seed.select(pathOf(first.messageId!)));
    expect(
      await runProtocol(seed.search({ header: { name: "Subject", value: "Lagging" } })),
    ).toEqual([]);
  });

  it("replaces only the draft's own versions, whatever else mentions its id", async () => {
    const saved = await Effect.runPromise(
      provider.saveDraft(accountId, { to: "", subject: "Mine", body: "1" }),
    );
    const drafts = pathOf(saved.messageId!);
    const decoy = mail({ subject: "Decoy" }).raw.replace(
      /^Message-ID: .*$/m,
      `Message-ID: ${saved.draftId}x`,
    );
    await runProtocol(seed.append(drafts, decoy));
    await Effect.runPromise(
      provider.saveDraft(accountId, {
        to: "",
        subject: "Mine",
        body: "2",
        draftId: saved.draftId,
      }),
    );
    await runProtocol(seed.select(drafts));
    expect(
      await runProtocol(seed.search({ header: { name: "Subject", value: "Decoy" } })),
    ).toHaveLength(1);
    await Effect.runPromise(provider.deleteDraft(accountId, saved.draftId));
    expect(
      await runProtocol(seed.search({ header: { name: "Subject", value: "Decoy" } })),
    ).toHaveLength(1);
    expect(await Effect.runPromise(provider.getDraftVersion(accountId, ""))).toBeNull();
    expect(
      await Effect.runPromise(provider.getDraftVersion(accountId, saved.draftId.slice(1, -1))),
    ).toBeNull();
  });

  it("creates, renames and deletes folders, keeping their mail", async () => {
    const label = await Effect.runPromise(provider.createLabel(accountId, "Projects/2026"));
    expect(label).toMatchObject({ name: "Projects/2026", type: "user" });
    const { id } = (await cachedByHeader(accountId, a.id))!;
    await Effect.runPromise(
      provider.modifyMessage(accountId, id, {
        addLabelIds: [label.id],
        removeLabelIds: ["INBOX"],
      }),
    );
    await sync(accountId);

    await Effect.runPromise(
      provider.updateLabel(accountId, { labelId: label.id, name: "Projects/Now" }),
    );
    const labels = await Effect.runPromise(provider.listLabels(accountId));
    const renamed = labels.find((l) => l.name === "Projects/Now")!;
    expect(renamed).toBeTruthy();
    expect((await cachedByHeader(accountId, a.id))!.labels).toContain(renamed.id);

    await Effect.runPromise(provider.deleteLabel(accountId, renamed.id));
    expect(pathOf((await cachedByHeader(accountId, a.id))!.id)).toBe("Archive");
    expect(
      (await Effect.runPromise(provider.listLabels(accountId))).some((l) => l.id === renamed.id),
    ).toBe(false);
  });

  it("hears new mail while idling", async () => {
    let changes = 0;
    const stop = provider.watch!(accountId, () => changes++);
    try {
      await waitFor(() => (changes > 0 ? true : undefined));
      changes = 0;
      await runProtocol(seed.append("INBOX", mail({ subject: "While idling" }).raw));
      await waitFor(() => (changes > 0 ? true : undefined));

      changes = 0;
      const connections = connectionCount();
      resumeNow();
      await waitFor(() => (changes > 0 ? true : undefined));
      expect(connectionCount()).toBe(connections);
      changes = 0;
      await runProtocol(seed.append("INBOX", mail({ subject: "After waking" }).raw));
      await waitFor(() => (changes > 0 ? true : undefined));
    } finally {
      await Effect.runPromise(stop());
    }
  }, 20_000);

  it("starts a folder over when its UIDVALIDITY changes", async () => {
    await runProtocol(seed.select("INBOX"));
    await runProtocol(seed.deleteMailbox("Work"));
    await runProtocol(seed.createMailbox("Work"));
    const w3 = mail({ subject: "Fresh report" });
    await runProtocol(seed.append("Work", w3.raw));
    const { uidValidity } = await runProtocol(seed.status("Work"));

    await sync(accountId);
    const work = (await Effect.runPromise(store.getMessageIdsWithPrefix(accountId, ""))).filter(
      (id) => pathOf(id) === "Work",
    );
    expect(work).toEqual([`${uidValidity}:${work[0]!.split(":")[1]}:Work`]);
    expect((await cachedByHeader(accountId, w3.id))!.labels.sort()).toEqual(["UNREAD", "Work"]);
  });

  const inSent = async (subject: string) => {
    await runProtocol(seed.select("Sent"));
    return runProtocol(
      seed.search({ header: { name: "Subject", value: subject }, deleted: false }),
    );
  };
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Sent's copies, once filing (checks at 1 and 4 seconds after the send, then an APPEND) is surely done. */
  const filedOnce = async (subject: string) => {
    const done = Date.now() + 5000;
    for (let i = 0; i < 60 && (await inSent(subject)).length === 0; i++) await sleep(200);
    await sleep(done - Date.now());
    return inSent(subject);
  };

  it("keeps where each copy was delivered, and reads it for mail cached before", async () => {
    const message = (subject: string, header: string, delivery: string[]) =>
      [
        ...delivery,
        "From: Bob <bob@example.com>",
        "To: Mail <mail@riverbank.example>",
        "Cc: Ann <ann@example.com>",
        `Subject: ${subject}`,
        `Message-ID: ${header}`,
        `Date: ${new Date().toUTCString()}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Picnic?",
        "",
      ].join("\r\n");
    // Sent To: mail@ with Bcc: me@, a message arrives twice, alike but for Original-Recipient.
    const bcc = `<bcc${counter++}@example.com>`;
    for (const to of ["mail@riverbank.example", "me@riverbank.example"]) {
      const delivery = [`Original-Recipient: rfc822;${to}`, `Delivered-To: ${accountId}`];
      await runProtocol(
        seed.append("INBOX", message("Saturday", bcc, delivery), { flags: ["\\Seen"] }),
      );
    }
    // Postfix delivers an alias's mail to the mailbox's own address, the alias in X-Original-To.
    const postfix = `<postfix${counter++}@example.com>`;
    const delivery = [`Delivered-To: ${accountId}`, "X-Original-To: me@riverbank.example"];
    await runProtocol(
      seed.append("INBOX", message("Sunday", postfix, delivery), { flags: ["\\Seen"] }),
    );
    await sync(accountId);

    const cached = async (header: string) => await idsByHeader(accountId, header);
    expect(await cached(bcc)).toHaveLength(2);
    const sendAs = ["me@riverbank.example", "mail@riverbank.example"];
    const inbox = async (alias?: string) =>
      (
        await Effect.runPromise(
          store.getThreadsPage(
            accountId,
            "INBOX",
            0,
            50,
            alias ? { address: alias, sendAs } : undefined,
          ),
        )
      ).messages
        .filter((m) => m.subject === "Saturday" || m.subject === "Sunday")
        .map((m) => m.subject)
        .sort();
    expect(await inbox("me@riverbank.example")).toEqual(["Saturday", "Sunday"]);
    expect(await inbox("mail@riverbank.example")).toEqual(["Saturday"]);
    expect(await inbox()).toEqual(["Saturday", "Sunday"]);
    const saturday = (
      await Effect.runPromise(store.getThreadsPage(accountId, "INBOX", 0, 50))
    ).messages.find((m) => m.subject === "Saturday")!;
    expect(saturday).toMatchObject({ threadCount: 1, cc: "Ann <ann@example.com>" });
    expect(
      await Effect.runPromise(
        store.getThreadForReading(accountId, saturday.threadId, "me@riverbank.example"),
      ),
    ).toHaveLength(1);

    // As if cached before summaries fetched the delivery headers: the backfill reads them.
    const ids = [...(await cached(bcc)), ...(await cached(postfix))];
    await Effect.runPromise(
      store.setDeliveredTo(
        accountId,
        ids.map((id) => ({ id, deliveredTo: [] })),
      ),
    );
    await Effect.runPromise(store.setKv(`imapDeliveredTo:${accountId}`, ""));
    // To and Cc alone: everything To mail@ is Mail's.
    expect(await inbox("me@riverbank.example")).toEqual([]);
    expect(await inbox("mail@riverbank.example")).toEqual(["Saturday", "Sunday"]);
    expect(await Effect.runPromise(provider.needsBackfill!(accountId))).toBe(true);
    await Effect.runPromise(
      provider.backfill!(accountId, {
        update: () => {},
        bumpRevision: () => {},
        assertActive: () => {},
        newMail: () => Effect.void,
      }),
    );
    expect(await Effect.runPromise(provider.needsBackfill!(accountId))).toBe(false);
    expect(await inbox("me@riverbank.example")).toEqual(["Saturday", "Sunday"]);
    expect(await inbox("mail@riverbank.example")).toEqual(["Saturday"]);
  });

  it("sends, filing it in Sent (and, sent to yourself, it arrives)", async ({ skip }) => {
    if (!server().smtp) skip();
    const subject = `Note to self ${counter++}`;
    await Effect.runPromise(
      provider.send(accountId, {
        to: accountId,
        bcc: "bob@example.com",
        subject,
        body: "Remember the milk.",
      }),
    );
    expect(await filedOnce(subject)).toHaveLength(1);
    await sync(accountId);
    const inSentIds = (
      await Effect.runPromise(store.getMessageIdsWithPrefix(accountId, ""))
    ).filter((id) => pathOf(id) === "Sent");
    const sent = (await Effect.runPromise(provider.getSummaries(accountId, inSentIds))).find(
      (m) => m.subject === subject,
    );
    expect(sent).toMatchObject({ subject, unread: false, labelIds: ["SENT"] });
    expect((await Effect.runPromise(provider.getMessage(accountId, sent!.id))).bcc).toBe(
      "bob@example.com",
    );

    let arrived: MessageSummary | undefined;
    for (let i = 0; i < 50 && !arrived; i++) {
      await sync(accountId);
      arrived = (await Effect.runPromise(store.getThreadMessages(accountId, sent!.threadId))).find(
        (m) => m.labelIds.includes("INBOX"),
      );
      if (!arrived) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(arrived).toMatchObject({ subject });
  }, 30_000);

  it("files no second copy when the server already put it in Sent", async ({ skip }) => {
    if (!server().smtp) skip();
    const subject = `Filed by the server ${counter++}`;
    const send = SmtpClient.prototype.send;
    const filing = vi.spyOn(SmtpClient.prototype, "send").mockImplementation(function (
      this: SmtpClient,
      envelope,
      raw,
    ) {
      return send
        .call(this, envelope, raw)
        .pipe(Effect.tap(() => seed.append("Sent", raw, { flags: ["\\Seen"] }).pipe(Effect.orDie)));
    });
    try {
      await Effect.runPromise(
        provider.send(accountId, { to: "bob@example.com", subject, body: "Hi" }),
      );
    } finally {
      filing.mockRestore();
    }
    expect(await filedOnce(subject)).toHaveLength(1);
  }, 30_000);

  it("sends a draft, leaving none behind", async ({ skip }) => {
    if (!server().smtp) skip();
    const subject = `From a draft ${counter++}`;
    const draft = await Effect.runPromise(
      provider.saveDraft(accountId, {
        to: "bob@example.com",
        subject,
        body: "1",
      }),
    );
    await sync(accountId);
    await Effect.runPromise(
      provider.sendDraft(accountId, draft.draftId, {
        to: "bob@example.com",
        subject,
        body: "2",
      }),
    );
    expect(await Effect.runPromise(provider.getDraftVersion(accountId, draft.draftId))).toBeNull();
    expect(
      await Effect.runPromise(store.getMessageLabelIds(accountId, draft.messageId!)),
    ).toBeNull();
    const [uid] = await filedOnce(subject);
    const [filed] = await runProtocol(seed.fetch([uid!], { envelope: true }));
    expect(filed!.envelope!.messageId).not.toBe(draft.draftId);
  }, 30_000);

  it("calls a send whose answer was lost uncertain, unless it's in Sent", async ({ skip }) => {
    if (!server().smtp) skip();
    const lost = (file: boolean) =>
      vi.spyOn(SmtpClient.prototype, "send").mockImplementation((_envelope, raw) =>
        Effect.gen(function* () {
          if (file) yield* seed.append("Sent", raw, { flags: ["\\Seen"] }).pipe(Effect.orDie);
          return yield* Effect.fail(
            new SmtpError("smtp didn't answer in time.", "timeout", { uncertain: true }),
          );
        }),
      );
    const subject = `Lost ${counter++}`;
    const draft = await Effect.runPromise(
      provider.saveDraft(accountId, {
        to: "bob@example.com",
        subject,
        body: "1",
      }),
    );
    let spy = lost(false);
    try {
      await expect(
        Effect.runPromise(
          provider.sendDraft(accountId, draft.draftId, {
            to: "bob@example.com",
            subject,
            body: "1",
          }),
        ),
      ).rejects.toBeInstanceOf(SendUncertain);
    } finally {
      spy.mockRestore();
    }
    expect(await Effect.runPromise(provider.getDraftVersion(accountId, draft.draftId))).toBe(
      draft.messageId,
    );
    spy = lost(true);
    try {
      await Effect.runPromise(
        provider.sendDraft(accountId, draft.draftId, {
          to: "bob@example.com",
          subject,
          body: "1",
        }),
      );
    } finally {
      spy.mockRestore();
    }
    expect(await Effect.runPromise(provider.getDraftVersion(accountId, draft.draftId))).toBeNull();
    expect(await filedOnce(subject)).toHaveLength(1);
  }, 30_000);

  it("sends a ready-made message without its Bcc", async ({ skip }) => {
    if (!server().smtp) skip();
    const subject = `Raw ${counter++}`;
    await Effect.runPromise(
      provider.sendRaw(
        accountId,
        [
          `From: ${accountId}`,
          `To: ${accountId}`,
          "Bcc: bob@example.com,",
          " carol@example.com",
          `Subject: ${subject}`,
          "",
          "Hi",
          "",
        ].join("\r\n"),
      ),
    );
    const [uid] = await filedOnce(subject);
    const [filed] = await runProtocol(seed.fetch([uid!], { headers: true }));
    expect(Object.keys(filed!.headers!)).not.toContain("bcc");
    expect(filed!.headers!.subject).toBe(subject);
  }, 30_000);

  it("says what's wrong with a wrong password", async () => {
    const { settings, password } = server();
    await Effect.runPromise(provider.removeAccount(accountId));
    await Effect.runPromise(setImapPassword(accountId, "nope"));
    try {
      const err = await sync(accountId).catch((e: unknown) => e);
      expect(provider.errorKind(err)).toBe("auth");
      expect(provider.describeError(err)).toBe(`Wrong password for ${settings.username}`);
      // Set aside, so nothing logs in with it again until the user enters one.
      expect(provider.isSignedIn(accountId)).toBe(false);
      await expect(sync(accountId)).rejects.toThrow(/Enter the password/);

      await Effect.runPromise(setImapPassword(accountId, "nope"));
      let told = 0;
      const stop = provider.watch!(accountId, () => told++);
      await waitFor(() => (told > 0 ? true : undefined));
      await Effect.runPromise(stop());
      expect(provider.isSignedIn(accountId)).toBe(false);
    } finally {
      await Effect.runPromise(setImapPassword(accountId, password));
    }
  }, 30_000);
}

const readState = S.decodeUnknownSync(S.Record(recordKey, S.Record(recordKey, S.Unknown)));
