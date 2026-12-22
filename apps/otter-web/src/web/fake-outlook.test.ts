import * as Effect from "effect/Effect";
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Platform, SqlDatabase } from "@otter/core";

const GRAPH = "https://graph.microsoft.com/v1.0";
const EMAIL = "jordan.lee@contoso.example";
const AUTH = { Authorization: `Bearer outlook-demo:${EMAIL}` };

const item = S.StructWithRest(S.Struct({ id: S.String }), [S.Record(recordKey, S.Unknown)]);
type Item = typeof item.Type;
const pageSchema = S.Struct({
  value: S.Array(item),
  "@odata.nextLink": S.optional(S.String),
  "@odata.deltaLink": S.optional(S.String),
});
type Page = typeof pageSchema.Type;
const readPage = S.decodeUnknownSync(pageSchema);
const readItem = S.decodeUnknownSync(item);
const readBatch = S.decodeUnknownSync(
  S.Struct({
    responses: S.Array(
      S.Struct({ id: S.String, status: S.Finite, body: S.Record(recordKey, S.Unknown) }),
    ),
  }),
);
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

/** What the fake doesn't answer: nothing in these tests reaches the network. */
const offline = async () =>
  new Response(JSON.stringify({ error: "offline in this test" }), { status: 401 });

async function install() {
  vi.resetModules();
  vi.stubGlobal("fetch", offline);
  const fake = await import("@otter/core/fake");
  await fake.installFakeOutlook(memoryFiles());
  return fake;
}

async function request(path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(path.startsWith("https://") ? path : `${GRAPH}${path}`, {
    ...init,
    headers: { ...AUTH, "Content-Type": "application/json", ...init.headers },
  });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}
const graph = async (path: string, init?: RequestInit) => readPage(await request(path, init));
const graphItem = async (path: string, init?: RequestInit) => readItem(await request(path, init));

async function followDelta(link: string, pageSize = 5) {
  const items: Item[] = [];
  let next: string | undefined = link;
  let deltaLink = "";
  let pages = 0;
  while (next) {
    const page: Page = await graph(next, { headers: { Prefer: `odata.maxpagesize=${pageSize}` } });
    items.push(...page.value);
    next = page["@odata.nextLink"];
    deltaLink = page["@odata.deltaLink"] ?? deltaLink;
    pages++;
  }
  return { items, deltaLink, pages };
}

const folderId = async (name: string) => (await graphItem(`/me/mailFolders/${name}?$select=id`)).id;

const select = "id,subject,isRead,parentFolderId,conversationId";

let shutdown: (() => Promise<void>) | undefined;
afterEach(async () => {
  await shutdown?.();
  shutdown = undefined;
  vi.unstubAllGlobals();
});

describe("the pretend Graph", () => {
  beforeEach(install);

  it("answers well-known folders in a $batch, and 404 for ones it doesn't have", async () => {
    const answer = readBatch(
      await request("/$batch", {
        method: "POST",
        body: JSON.stringify({
          requests: ["inbox", "archive", "syncissues"].map((name, i) => ({
            id: String(i),
            method: "GET",
            url: `/me/mailFolders/${name}?$select=id`,
          })),
        }),
      }),
    );
    const byId = new Map(answer.responses.map((r) => [r.id, r]));
    expect(byId.get("0")).toMatchObject({ status: 200, body: { id: expect.any(String) } });
    expect(byId.get("1")?.status).toBe(200);
    expect(byId.get("2")?.status).toBe(404);
    expect(Object.keys(byId.get("0")!.body)).toEqual(["id"]);
  });

  it("lists a folder page by page, then answers what changed since", async () => {
    const inbox = await folderId("inbox");
    const archive = await folderId("archive");
    const first = await followDelta(`/me/mailFolders/${inbox}/messages/delta?$select=${select}`);
    const { value: listed } = await graph(`/me/mailFolders/${inbox}/messages?$top=100&$select=id`);
    expect(first.pages).toBeGreaterThan(1);
    expect(first.items.map((m) => m.id).sort()).toEqual(listed.map((m) => m.id).sort());
    expect(first.items.every((m) => m.parentFolderId === inbox && !("@removed" in m))).toBe(true);

    const quiet = await followDelta(first.deltaLink);
    expect(quiet.items).toEqual([]);

    const [read, moved, gone] = first.items;
    await request(`/me/messages/${read.id}`, {
      method: "PATCH",
      body: JSON.stringify({ isRead: !read.isRead }),
    });
    const movedTo = await graphItem(`/me/messages/${moved.id}/move`, {
      method: "POST",
      body: JSON.stringify({ destinationId: "archive" }),
    });
    expect(movedTo).toMatchObject({ id: moved.id, parentFolderId: archive });
    await request(`/me/messages/${gone.id}/permanentDelete`, { method: "POST" });

    const changes = await followDelta(quiet.deltaLink);
    expect(changes.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: read.id, isRead: !read.isRead }),
        { id: moved.id, "@removed": { reason: "deleted" } },
        { id: gone.id, "@removed": { reason: "deleted" } },
      ]),
    );
    expect(changes.items).toHaveLength(3);
    const archived = await followDelta(`/me/mailFolders/${archive}/messages/delta`);
    expect(archived.items.map((m) => m.id)).toContain(moved.id);
    expect((await followDelta(changes.deltaLink)).items).toEqual([]);
  });

  it("filters and searches as core asks", async () => {
    const flagged = await graph(
      `/me/messages?$filter=${encodeURIComponent("flag/flagStatus eq 'flagged' and isRead eq false")}&$select=id,subject`,
    );
    expect(flagged.value.map((m) => m.subject)).toEqual(
      expect.arrayContaining([
        "Action needed: renew your VPN certificate by Friday",
        "RE: Reader redesign: phase 2 scope",
      ]),
    );
    const finance = await graph(
      `/me/messages?$filter=${encodeURIComponent("categories/any(c:c eq 'Finance')")}&$select=id,categories`,
    );
    expect(finance.value.length).toBe(2);
    const important = await graph(
      `/me/messages?$filter=${encodeURIComponent("importance eq 'high'")}&$select=id`,
    );
    expect(important.value).toHaveLength(1);
    const search = await graph(
      `/me/messages?$search=${encodeURIComponent('"from:priya hasattachments:true"')}&$select=id,subject`,
    );
    // The invitation and its update (Exchange moved the first to Deleted Items).
    expect(search.value.map((m) => m.subject)).toEqual([
      expect.stringContaining("Sprint review"),
      expect.stringContaining("Sprint review"),
    ]);
    const words = await graph(
      `/me/messages?$search=${encodeURIComponent('"\\"ramen place\\""')}&$select=id,subject`,
    );
    expect(words.value.map((m) => m.subject)).toEqual(["Lunch on Thursday?"]);
  });

  it("replies, sends to itself, and accepts MIME through sendMail", async () => {
    const { value } = await graph(
      `/me/messages?$filter=${encodeURIComponent("isDraft eq false")}&$search=${encodeURIComponent('"subject:lunch"')}&$select=id,conversationId,internetMessageId`,
    );
    const lunch = value[0];
    const reply = await graphItem(`/me/messages/${lunch.id}/createReply`, { method: "POST" });
    expect(reply).toMatchObject({ isDraft: true, conversationId: lunch.conversationId });
    await request(`/me/messages/${reply.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        toRecipients: [{ emailAddress: { address: EMAIL } }],
        body: { contentType: "html", content: "<p>See you there</p>" },
      }),
    });
    await request(`/me/messages/${reply.id}/send`, { method: "POST" });
    const sent = await graphItem(`/me/messages/${reply.id}?$select=isDraft,parentFolderId`);
    expect(sent).toMatchObject({ isDraft: false, parentFolderId: await folderId("sentitems") });
    const thread = await graph(
      `/me/messages?$filter=${encodeURIComponent(`conversationId eq '${String(lunch.conversationId)}'`)}&$select=id,parentFolderId,isRead`,
    );
    const inbox = await folderId("inbox");
    expect(thread.value.filter((m) => m.parentFolderId === inbox && !m.isRead)).toHaveLength(2);

    const mime = [
      `From: Jordan Lee <${EMAIL}>`,
      "To: Diego <diego.ramirez@contoso.example>",
      "Subject: Accepted: lunch",
      `In-Reply-To: ${String(lunch.internetMessageId)}`,
      "Content-Type: text/plain; charset=UTF-8",
      "",
      "Yes!",
    ].join("\r\n");
    await fetch(`${GRAPH}/me/sendMail`, {
      method: "POST",
      headers: { ...AUTH, "Content-Type": "text/plain" },
      body: btoa(mime),
    });
    const after = await graph(
      `/me/messages?$filter=${encodeURIComponent(`conversationId eq '${String(lunch.conversationId)}'`)}&$select=subject`,
    );
    expect(after.value.map((m) => m.subject)).toContain("Accepted: lunch");
  });

  it("finds the invitation's event and answers it", async () => {
    const uid = "sprint-review-demo@acme.example";
    const found = await graph(
      `/me/events?$filter=${encodeURIComponent(`iCalUId eq '${uid}'`)}&$top=1`,
    );
    expect(found.value[0]).toMatchObject({ responseStatus: { response: "notResponded" } });
    await request(`/me/events/${found.value[0].id}/accept`, {
      method: "POST",
      body: JSON.stringify({ sendResponse: true }),
    });
    const event = await graphItem(`/me/events/${found.value[0].id}`);
    expect(event).toMatchObject({ responseStatus: { response: "accepted" }, showAs: "busy" });
  });
});

async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 1000; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function boot() {
  const fake = await install();
  const { startCore } = await import("@otter/core");
  const { mailStore } = await import("@otter/core/testing");
  const sqlite = "node:sqlite";
  const { DatabaseSync } = (await import(/* @vite-ignore */ sqlite)) as {
    DatabaseSync: new (path: string) => SqlDatabase;
  };
  const database = new DatabaseSync(":memory:");
  const unused = () => {
    throw new Error("Not in this test.");
  };
  const platform: Platform = {
    kind: "web",
    appVersion: "test",
    log: () => {},
    database: () => database,
    files: memoryFiles(),
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    userFiles: { open: unused, save: unused, pick: unused },
    google: {
      load: async () => {},
      addAccount: unused,
      cancelSignIn: () => {},
      isSignedIn: () => false,
      getAccessToken: unused,
      getIdToken: unused,
      removeTokens: async () => {},
    },
    microsoft: fake.demoMicrosoftAuth(),
    connect: unused,
    relayUrl: "https://relay.demo.invalid",
    relaySession: "cookie",
    broadcast: () => {},
    notify: () => {},
    setUnreadCount: () => {},
    onResume: () => () => {},

    offlineDownloads: false,
  };
  vi.spyOn(console, "log").mockImplementation(() => {});
  // After resetModules: the extensions must share this test's fresh core.
  const { webExtensions } = await import("./extensions");
  const backend = await startCore(platform, webExtensions);
  shutdown = backend.shutdown;
  const invoke = <T>(channel: string, params?: unknown) =>
    backend.invoke(channel, params) as Promise<T>;
  return { mailStore, invoke };
}

type Row = { id: string; threadId: string; subject: string; labelIds: string[] };

// Each test boots core cold, which CI's runners take seconds over.
describe("core's Outlook provider on the demo mailbox", { timeout: 60_000 }, () => {
  it("saves draft edits and same-named replacement attachments without duplicating drafts", async () => {
    const { invoke } = await boot();
    const file = (text: string) => ({
      name: "notes.txt",
      mimeType: "text/plain",
      base64: btoa(text),
    });
    const first = await invoke<{ draftId: string; messageId: string; revision: string }>(
      "gmail:saveDraft",
      {
        accountId: EMAIL,
        to: EMAIL,
        subject: "Draft test",
        body: "First",
        bcc: "private@contoso.example",
        attachments: [file("old")],
      },
    );
    const detail = await invoke<{ attachments: { id: string }[] }>("gmail:getMessage", {
      accountId: EMAIL,
      messageId: first.messageId,
    });
    const cached = await invoke<{ bcc: string }>("gmail:getMessage", {
      accountId: EMAIL,
      messageId: first.messageId,
    });
    expect(cached.bcc).toContain("private@contoso.example");
    const oldBytes = await invoke<{ base64: string }>("gmail:getAttachmentData", {
      accountId: EMAIL,
      messageId: first.messageId,
      attachmentId: detail.attachments[0].id,
    });
    expect(atob(oldBytes.base64)).toBe("old");
    const second = await invoke<{ draftId: string; messageId: string; revision: string }>(
      "gmail:saveDraft",
      {
        accountId: EMAIL,
        draftId: first.draftId,
        expectMessageId: first.messageId,
        expectRevision: first.revision,
        to: EMAIL,
        subject: "Draft test",
        body: "Second",
        bcc: "private@contoso.example",
        attachments: [file("new")],
      },
    );
    expect(second.draftId).toBe(first.draftId);
    expect(second.messageId).toBe(first.messageId);
    expect(second.revision).not.toBe(first.revision);
    const files = await graph(`/me/messages/${second.messageId}/attachments`);
    expect(files.value).toHaveLength(1);
    expect(atob(files.value[0].contentBytes as string)).toBe("new");
    const nextDetail = await invoke<{ attachments: { id: string }[] }>("gmail:getMessage", {
      accountId: EMAIL,
      messageId: second.messageId,
    });
    const newBytes = await invoke<{ base64: string }>("gmail:getAttachmentData", {
      accountId: EMAIL,
      messageId: second.messageId,
      attachmentId: nextDetail.attachments[0].id,
    });
    expect(atob(newBytes.base64)).toBe("new");
    const saved = await graphItem(`/me/messages/${second.messageId}`);
    expect((saved.body as { content: string }).content).toContain("Second");
    await invoke("gmail:deleteDraft", { accountId: EMAIL, draftId: second.draftId });
    expect(
      await invoke("gmail:getDraftVersion", { accountId: EMAIL, draftId: second.draftId }),
    ).toMatchObject({ messageId: null });
  });

  it("detects external Outlook draft edits despite the message ID staying fixed", async () => {
    const { invoke } = await boot();
    const draft = await invoke<{ draftId: string; messageId: string; revision: string }>(
      "gmail:saveDraft",
      { accountId: EMAIL, to: EMAIL, subject: "Shared draft", body: "Initial" },
    );
    await request(`/me/messages/${draft.messageId}`, {
      method: "PATCH",
      body: JSON.stringify({ body: { contentType: "html", content: "<p>Edited elsewhere</p>" } }),
    });
    const result = await invoke("gmail:saveDraft", {
      accountId: EMAIL,
      draftId: draft.draftId,
      expectMessageId: draft.messageId,
      expectRevision: draft.revision,
      to: EMAIL,
      subject: "Shared draft",
      body: "My edit",
    });
    expect(result).toMatchObject({ conflict: true, messageId: draft.messageId });
    expect((await graphItem(`/me/messages/${draft.messageId}`)).body).toMatchObject({
      content: "<p>Edited elsewhere</p>",
    });
    const fresh = await invoke<{ draftRevision: string; bodyHtml: string }>(
      "gmail:loadDraftVersion",
      { accountId: EMAIL, draftId: draft.draftId, messageId: draft.messageId },
    );
    expect(fresh.draftRevision).not.toBe(draft.revision);
    expect(fresh.bodyHtml).toContain("Edited elsewhere");
  });

  it("rejects a draft edit that races between the revision check and the write", async () => {
    const { invoke } = await boot();
    const draft = await invoke<{ draftId: string; messageId: string; revision: string }>(
      "gmail:saveDraft",
      { accountId: EMAIL, to: EMAIL, subject: "Race", body: "Initial" },
    );
    const transport = globalThis.fetch;
    let raced = false;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      if (!raced && init?.method === "PATCH" && new Headers(init.headers).has("If-Match")) {
        raced = true;
        await transport(`${GRAPH}/me/messages/${draft.messageId}`, {
          method: "PATCH",
          headers: { ...AUTH, "Content-Type": "application/json" },
          body: JSON.stringify({ body: { contentType: "html", content: "<p>Other edit</p>" } }),
        });
      }
      return transport(input, init);
    });
    expect(
      await invoke("gmail:saveDraft", {
        accountId: EMAIL,
        draftId: draft.draftId,
        expectRevision: draft.revision,
        to: EMAIL,
        subject: "Race",
        body: "My edit",
      }),
    ).toMatchObject({ conflict: true, messageId: draft.messageId });
    expect(raced).toBe(true);
    expect((await graphItem(`/me/messages/${draft.messageId}`)).body).toMatchObject({
      content: "<p>Other edit</p>",
    });
  });

  it("deleting a draft that another client already sent leaves the sent message alone", async () => {
    const { invoke } = await boot();
    const draft = await invoke<{ draftId: string; messageId: string }>("gmail:saveDraft", {
      accountId: EMAIL,
      to: EMAIL,
      subject: "Sent elsewhere",
      body: "Keep this",
    });
    await request(`/me/messages/${draft.messageId}/send`, { method: "POST" });
    await invoke("gmail:deleteDraft", { accountId: EMAIL, draftId: draft.draftId });
    expect(await graphItem(`/me/messages/${draft.messageId}`)).toMatchObject({
      isDraft: false,
      subject: "Sent elsewhere",
    });
  });

  it("deleting an Outlook folder moves cached mail to Trash without losing headers or bodies", async () => {
    const { mailStore, invoke } = await boot();
    await until(
      async () => (await Effect.runPromise(mailStore.countAllMessages(EMAIL))) === 26,
      "initial mailbox",
    );
    const labels = await invoke<{ id: string; name: string }[]>("gmail:listLabels", {
      accountId: EMAIL,
    });
    const folder = labels.find((l) => l.name === "Clients/Acme")!;
    const ids = await Effect.runPromise(mailStore.getMessageIdsForLabel(EMAIL, folder.id));
    expect(ids.length).toBeGreaterThan(0);
    const before = await invoke<{ subject: string; bodyHtml: string }>("gmail:getMessage", {
      accountId: EMAIL,
      messageId: ids[0],
    });
    await invoke("gmail:deleteLabel", { accountId: EMAIL, labelId: folder.id });
    expect(await Effect.runPromise(mailStore.getMessageLabelIds(EMAIL, ids[0]))).toContain("TRASH");
    expect(await Effect.runPromise(mailStore.getMessageDetail(EMAIL, ids[0]))).toMatchObject({
      subject: before.subject,
      bodyHtml: before.bodyHtml,
    });
  });

  it("opening a message deleted elsewhere drops it from the cache instead of failing", async () => {
    const { mailStore, invoke } = await boot();
    await until(
      async () => (await Effect.runPromise(mailStore.countAllMessages(EMAIL))) === 26,
      "initial mailbox",
    );
    const ids = await Effect.runPromise(mailStore.getMessageIdsForLabel(EMAIL, "INBOX"));
    const [gone, refused] = await Effect.runPromise(
      Effect.filter(ids, (id) =>
        Effect.map(mailStore.getMessageDetail(EMAIL, id), (detail) => !detail),
      ),
    );
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const error = (status: number, code: string) =>
        new Response(JSON.stringify({ error: { code, message: code } }), { status });
      if (url.includes(`/messages/${gone}`))
        return Promise.resolve(error(404, "ErrorItemNotFound"));
      if (url.includes(`/messages/${refused}`)) return Promise.resolve(error(400, "BadRequest"));
      return answer(input, init);
    });
    const revision = (
      await invoke<{ revision: number }>("gmail:getSyncStatus", { accountId: EMAIL })
    ).revision;

    expect(await invoke("gmail:getMessage", { accountId: EMAIL, messageId: gone })).toBeNull();
    expect(await Effect.runPromise(mailStore.getMessageIdsForLabel(EMAIL, "INBOX"))).not.toContain(
      gone,
    );
    expect(
      (await invoke<{ revision: number }>("gmail:getSyncStatus", { accountId: EMAIL })).revision,
    ).toBeGreaterThan(revision);

    await expect(
      invoke("gmail:getMessage", { accountId: EMAIL, messageId: refused }),
    ).rejects.toThrow(/400/);
    expect(await Effect.runPromise(mailStore.getMessageIdsForLabel(EMAIL, "INBOX"))).toContain(
      refused,
    );
  });

  it("marks every unread message in a folder read", async () => {
    const { mailStore, invoke } = await boot();
    await until(
      async () => (await Effect.runPromise(mailStore.countAllMessages(EMAIL))) === 26,
      "initial mailbox",
    );
    const unread = () => Effect.runPromise(mailStore.getUnreadIdsForLabel(EMAIL, "INBOX"));
    const ids = await unread();
    expect(ids.length).toBeGreaterThan(0);

    await invoke("gmail:markLabelRead", { accountId: EMAIL, labelId: "INBOX" });
    expect(await unread()).toEqual([]);
    for (const id of ids) {
      expect(await graphItem(`/me/messages/${id}`)).toMatchObject({ isRead: true });
    }
  });

  it("category edits keep messages in their folder, while folder moves keep categories", async () => {
    const { mailStore, invoke } = await boot();
    await until(
      async () => (await Effect.runPromise(mailStore.countAllMessages(EMAIL))) === 26,
      "initial mailbox",
    );
    const labels = await invoke<{ id: string; name: string }[]>("gmail:listLabels", {
      accountId: EMAIL,
    });
    const target = labels.find((l) => l.name === "Clients/Acme")!;
    const inbox = await graph(`/me/mailFolders/${await folderId("inbox")}/messages?$top=100`);
    const mail = inbox.value.find((m) => String(m.subject).startsWith("Action needed"))!;
    const originalFolder = mail.parentFolderId;
    await invoke("gmail:modifyMessage", {
      accountId: EMAIL,
      messageId: mail.id,
      addLabelIds: ["category:Finance"],
    });
    expect(await graphItem(`/me/messages/${mail.id}`)).toMatchObject({
      parentFolderId: originalFolder,
      categories: expect.arrayContaining(["Finance", "Urgent"]),
    });
    await invoke("gmail:modifyMessage", {
      accountId: EMAIL,
      messageId: mail.id,
      addLabelIds: [target.id],
      removeLabelIds: ["INBOX"],
    });
    expect(await graphItem(`/me/messages/${mail.id}`)).toMatchObject({
      parentFolderId: target.id.slice("folder:".length),
      categories: expect.arrayContaining(["Finance", "Urgent"]),
    });
    await invoke("gmail:modifyThread", {
      accountId: EMAIL,
      threadId: mail.conversationId,
      addLabelIds: ["INBOX"],
      removeLabelIds: [target.id],
    });
    expect(await graphItem(`/me/messages/${mail.id}`)).toMatchObject({
      parentFolderId: originalFolder,
      categories: expect.arrayContaining(["Finance", "Urgent"]),
    });
  });

  it("adds the mailbox, syncs it, and reads and changes its mail", async () => {
    const { mailStore, invoke } = await boot();
    const accounts = await invoke<{ id: string; provider?: string }[]>("gmail:listAccounts");
    expect(accounts).toEqual([expect.objectContaining({ id: EMAIL, provider: "outlook" })]);

    const synced = async () => {
      await until(async () => {
        const status = await invoke<{ syncing: boolean; fullSyncDone: boolean; error?: string }>(
          "gmail:getSyncStatus",
          { accountId: EMAIL },
        );
        if (status.error) throw new Error(status.error);
        return status.fullSyncDone && !status.syncing;
      }, "a sync");
    };
    await synced();
    const ids = (label: string) => Effect.runPromise(mailStore.getMessageIdsForLabel(EMAIL, label));
    expect(await Effect.runPromise(mailStore.countAllMessages(EMAIL))).toBe(26);
    expect((await Effect.runPromise(mailStore.getLabels(EMAIL))).map((l) => l.name)).toEqual(
      expect.arrayContaining(["INBOX", "Clients", "Clients/Acme", "Finance", "Travel", "Urgent"]),
    );
    expect(await ids("INBOX")).toHaveLength(11);
    expect(await ids("SPAM")).toHaveLength(2);
    expect(await ids("TRASH")).toHaveLength(2);
    expect(await ids("DRAFT")).toHaveLength(1);
    expect(await ids("IMPORTANT")).toHaveLength(1);
    expect(await ids("category:Finance")).toHaveLength(2);

    const list = async (label: string) =>
      (
        await invoke<{ messages: Row[] }>("gmail:listMessages", {
          accountId: EMAIL,
          labelIds: [label],
          maxResults: 50,
        })
      ).messages;
    const inbox = await list("INBOX");
    const cached = (
      await Effect.runPromise(
        Effect.forEach(inbox, (row) => mailStore.getThreadMessages(EMAIL, row.threadId)),
      )
    ).flat();
    const find = (subject: string) =>
      cached.find((m) => m.subject === subject && m.labelIds.includes("INBOX"))!;

    type Detail = {
      bodyHtml: string | null;
      attachments: { filename: string; contentId?: string }[];
    };
    const photos = await invoke<Detail>("gmail:getMessage", {
      accountId: EMAIL,
      messageId: find("Photos from Tuesday's workshop").id,
    });
    expect(photos.attachments).toEqual([
      expect.objectContaining({ filename: "whiteboard.svg", contentId: "whiteboard" }),
    ]);
    const invoice = await invoke<Detail>("gmail:getMessage", {
      accountId: EMAIL,
      messageId: find("Invoice INV-2041 from Fabrikam Print").id,
    });
    expect(invoice.attachments.map((a) => a.filename)).toEqual(["INV-2041.pdf"]);

    const invite = cached.find((m) => m.subject.startsWith("Sprint review"))!;
    type Invite = { uid: string; response: string; calendarAccess: boolean };
    expect(
      await invoke<Invite>("calendar:getInvite", { accountId: EMAIL, messageId: invite.id }),
    ).toMatchObject({
      uid: "sprint-review-demo@acme.example",
      response: "needsAction",
      calendarAccess: true,
    });
    expect(
      await invoke<Invite>("calendar:respond", {
        accountId: EMAIL,
        messageId: invite.id,
        response: "tentative",
      }),
    ).toMatchObject({ response: "tentative" });

    const newsletter = find("Design Weekly #58: Calm interfaces");
    expect(
      await invoke("gmail:getUnsubscribe", { accountId: EMAIL, messageId: newsletter.id }),
    ).toMatchObject({ method: "oneClick", target: "designweekly.example" });

    const offsite = find("RE: Contoso offsite: venue shortlist");
    await invoke("gmail:modifyThread", {
      accountId: EMAIL,
      threadId: offsite.threadId,
      removeLabelIds: ["INBOX"],
    });
    const lunch = find("Lunch on Thursday?");
    await invoke("gmail:modifyMessage", {
      accountId: EMAIL,
      messageId: lunch.id,
      addLabelIds: ["STARRED", "category:Follow up"],
      removeLabelIds: ["UNREAD"],
    });
    await invoke("gmail:sendMessage", {
      accountId: EMAIL,
      to: EMAIL,
      subject: "Note to self",
      body: "Agenda for the design track",
    });
    const archive = await folderId("archive");
    const conversation = await graph(
      `/me/messages?$filter=${encodeURIComponent(`conversationId eq '${offsite.threadId}'`)}&$select=parentFolderId`,
    );
    expect(conversation.value.filter((m) => m.parentFolderId === archive)).toHaveLength(2);
    expect(
      await graphItem(`/me/messages/${lunch.id}?$select=flag,categories,isRead`),
    ).toMatchObject({ flag: { flagStatus: "flagged" }, categories: ["Follow up"], isRead: true });

    await invoke("gmail:syncAccount", { accountId: EMAIL });
    await until(
      async () =>
        ((await Effect.runPromise(mailStore.getAllMessageLabels(EMAIL))).size ?? 0) === 27,
      "the sent message and its copy in the inbox",
    );
    await synced();
    const labels = await Effect.runPromise(mailStore.getAllMessageLabels(EMAIL));
    const labelsOf = (id: string) => labels.get(id) ?? [];
    for (const m of await Effect.runPromise(mailStore.getThreadMessages(EMAIL, offsite.threadId))) {
      expect(labelsOf(m.id)).not.toContain("INBOX");
    }
    expect(labelsOf(lunch.id)).toEqual(
      expect.arrayContaining(["INBOX", "STARRED", "category:Follow up"]),
    );
    expect(labelsOf(lunch.id)).not.toContain("UNREAD");
    const row = (await list("INBOX")).find((m) => m.subject === "Note to self")!;
    expect(
      (await Effect.runPromise(mailStore.getThreadMessages(EMAIL, row.threadId))).map((m) =>
        m.labelIds.sort(),
      ),
    ).toEqual(expect.arrayContaining([["SENT"], ["INBOX", "UNREAD"]]));
  });

  it("adds an invitation that isn't in the calendar, and never answers it by email", async () => {
    const { mailStore, invoke } = await boot();
    await until(async () => {
      const status = await invoke<{ fullSyncDone: boolean; syncing: boolean }>(
        "gmail:getSyncStatus",
        { accountId: EMAIL },
      );
      return status.fullSyncDone && !status.syncing;
    }, "a sync");
    const { messages } = await invoke<{ messages: Row[] }>("gmail:listMessages", {
      accountId: EMAIL,
      labelIds: ["INBOX"],
      maxResults: 50,
    });
    const invite = (
      await Effect.runPromise(
        Effect.forEach(messages, (r) => mailStore.getThreadMessages(EMAIL, r.threadId)),
      )
    )
      .flat()
      .find((m) => m.subject.startsWith("Sprint review"))!;
    const uid = "sprint-review-demo@acme.example";
    const filter = `$filter=${encodeURIComponent(`iCalUId eq '${uid}'`)}`;
    const [event] = (await graph(`/me/events?${filter}`)).value;
    await request(`/me/events/${event!.id}`, { method: "DELETE" });
    const sent = async () =>
      (await graph(`/me/mailFolders/sentitems/messages?$select=id&$top=100`)).value.length;
    const sentBefore = await sent();

    type Invite = { inCalendar: boolean; added: boolean; start: string };
    const before = await invoke<Invite>("calendar:getInvite", {
      accountId: EMAIL,
      messageId: invite.id,
    });
    expect(before).toMatchObject({ inCalendar: false, added: false });
    await expect(
      invoke("calendar:respond", { accountId: EMAIL, messageId: invite.id, response: "accepted" }),
    ).rejects.toThrow("isn't in your calendar");
    expect(await sent()).toBe(sentBefore);

    expect(
      await invoke<Invite>("calendar:addInvite", {
        accountId: EMAIL,
        messageId: invite.id,
        targetAccountId: EMAIL,
      }),
    ).toMatchObject({ inCalendar: false, added: true });
    const created = (await graph(`/me/events`)).value.find(
      (e) => e.subject === "Sprint review: reader redesign",
    ) as { start: { dateTime: string }; isOrganizer: boolean } | undefined;
    expect(created).toBeDefined();
    expect(new Date(`${created!.start.dateTime.replace(/\.\d+$/, "")}Z`).toISOString()).toBe(
      new Date(before.start).toISOString(),
    );
    expect(await sent()).toBe(sentBefore);
  });
});
