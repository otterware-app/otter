import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";

import { onTestFinished, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Platform, SqlDatabase } from "@otter/runtime/platform";
import type { MailAccount } from "@otter/contracts/mail-model";

import { recordKey } from "@otter/contracts/formats";
const readDelta = S.decodeUnknownSync(S.Record(recordKey, S.Record(recordKey, S.Unknown)));
const readPatch = S.decodeUnknownSync(
  S.Struct({
    subject: S.optional(S.String),
    isRead: S.optional(S.Boolean),
    flag: S.optional(S.Struct({ flagStatus: S.String })),
    categories: S.optional(S.mutable(S.Array(S.String))),
  }),
);
const readTranslation = S.decodeUnknownSync(S.Struct({ inputIds: S.Array(S.String) }));
const readMove = S.decodeUnknownSync(S.Struct({ destinationId: S.String }));
const readBatch = S.decodeUnknownSync(
  S.Struct({
    requests: S.Array(
      S.Struct({ id: S.String, method: S.String, url: S.String, body: S.optional(S.Unknown) }),
    ),
  }),
);
const account: MailAccount = {
  id: "me@contoso.test",
  email: "me@contoso.test",
  name: "Me",
  provider: "outlook",
};

const FOLDERS = [
  "inbox",
  "archive",
  "sentitems",
  "drafts",
  "deleteditems",
  "junkemail",
  "scheduled",
];

const RECOVERABLE = new Set([
  "recoverableitemsdeletions",
  "recoverableitemspurges",
  "recoverableitemsversions",
]);

type Message = {
  id: string;
  folder: string;
  conversationId: string;
  subject: string;
  isRead: boolean;
  flagged: boolean;
  importance: "normal" | "high";
  categories: string[];
  fromMe: boolean;
  draft?: boolean;
  body?: string;
  date: number;
  modified?: number;
  version: number;
};

let messages: Map<string, Message>;
let version: number;
let leftFolder: { id: string; folder: string; version: number }[];
let writes: { method: string; path: string; body?: unknown }[];
let searches: { path: string; search: string }[];
let notified: string[];
let sparseDeltas: boolean;
let failedReads: boolean;
let denied: { delta?: string; children?: string; message?: string; status: number };
let subfolders: Record<string, string[]>;
let expired: Set<string>;
let lagging: Set<string>;
let restIds: boolean;
let recoverableKnown: boolean;
let failedTranslations: boolean;
/** Answers the next matching request with `status`; with `apply`, after doing it anyway. */
let failures: { method: string; suffix: string; status: number; apply?: boolean }[];
let created: number;
let listing: {
  pageSize?: number;
  failAt?: { folder: string; skip: number };
  removedAt?: (folder: string, skip: number) => string[];
};

function deliver(id: string, folder: string, patch: Partial<Message> = {}): Message {
  const m: Message = {
    id,
    folder,
    conversationId: `conv-${id}`,
    subject: `Subject ${id}`,
    isRead: false,
    flagged: false,
    importance: "normal",
    categories: [],
    fromMe: folder === "sentitems",
    date: Date.now(),
    version: ++version,
    ...patch,
  };
  messages.set(id, m);
  return m;
}

function move(id: string, folder: string): void {
  const m = messages.get(id)!;
  leftFolder.push({ id, folder: m.folder, version: ++version });
  m.folder = folder;
  m.version = version;
}

function remove(id: string): void {
  const m = messages.get(id)!;
  leftFolder.push({ id, folder: m.folder, version: ++version });
  messages.delete(id);
}

let restPrefix: string;
const isRest = (id: string) => /^A[AQ]Mk\./.test(id);
const restIdOf = (m: Message) => `${restPrefix}.${m.folder}.${m.id}`;

function byRestId(id: string): Message | undefined {
  const [, folder, ...rest] = id.split(".");
  const m = messages.get(rest.join("."));
  return m?.folder === folder ? m : undefined;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const refusal = () =>
  json({ error: { code: "ErrorAccessDenied", message: "Access is denied." } }, denied.status);

const notFound = () => json({ error: { code: "ErrorItemNotFound", message: "Not found." } }, 404);

const resource = (m: Message) => ({
  id: m.id,
  conversationId: m.conversationId,
  subject: m.subject,
  bodyPreview: `Preview of ${m.id}`,
  from: {
    emailAddress: m.fromMe
      ? { name: "Me", address: account.email }
      : { name: "Sender", address: "sender@example.test" },
  },
  toRecipients: [{ emailAddress: { name: "Me", address: account.email } }],
  receivedDateTime: new Date(m.date).toISOString(),
  lastModifiedDateTime: new Date(m.modified ?? m.date).toISOString(),
  isRead: m.isRead,
  isDraft: m.draft ?? m.folder === "drafts",
  flag: { flagStatus: m.flagged ? "flagged" : "notFlagged" },
  importance: m.importance,
  categories: m.categories,
  hasAttachments: false,
  parentFolderId: m.folder,
  internetMessageId: `<${m.id}@example.test>`,
  changeKey: String(m.version),
});

function handle(method: string, url: URL, body: unknown): Response {
  const path = url.pathname.replace(/^\/(v1\.0|beta)/, "");
  const failure = failures.findIndex((f) => f.method === method && path.endsWith(f.suffix));
  if (failure >= 0) {
    const [f] = failures.splice(failure, 1);
    const fail = () =>
      json({ error: { code: "ErrorInternalServerError", message: "Lost." } }, f!.status);
    if (!f!.apply) {
      if (method !== "GET") writes.push({ method, path, body });
      return fail();
    }
    handle(method, url, body);
    return fail();
  }
  if (method !== "GET") writes.push({ method, path, body });

  if (path === "/me/messages" && method === "POST") {
    const m = deliver(`new${++created}`, "drafts", { fromMe: true, draft: true });
    m.subject = readPatch(body).subject ?? "";
    return json(resource(m));
  }
  const action = /^\/me\/messages\/([^/]+)\/(createReply|send|attachments)$/.exec(path);
  if (action) {
    const m = messages.get(decodeURIComponent(action[1]!));
    if (!m) return notFound();
    if (action[2] === "attachments") return method === "GET" ? json({ value: [] }) : json({});
    if (action[2] === "createReply") {
      const reply = deliver(`new${++created}`, "drafts", {
        fromMe: true,
        draft: true,
        conversationId: m.conversationId,
        subject: `RE: ${m.subject}`,
      });
      return json(resource(reply));
    }
    m.draft = false;
    move(m.id, "sentitems");
    return new Response(null, { status: 202 });
  }

  const wellKnown = /^\/me\/mailFolders\/([a-z]+)$/.exec(path);
  if (wellKnown && FOLDERS.includes(wellKnown[1]!)) return json({ id: wellKnown[1] });
  if (wellKnown && wellKnown[1] === "outbox") return json({ id: "outbox" });
  if (wellKnown && recoverableKnown && RECOVERABLE.has(wellKnown[1]!)) {
    return json({ id: wellKnown[1] });
  }
  if (wellKnown) return notFound();
  const folderInfo = (id: string) => ({
    id,
    displayName: id,
    childFolderCount: subfolders[id]?.length ?? 0,
    unreadItemCount: [...messages.values()].filter((m) => m.folder === id && !m.isRead).length,
    totalItemCount: [...messages.values()].filter((m) => m.folder === id).length,
  });
  const children = /^\/me\/mailFolders\/([a-z]+)\/childFolders$/.exec(path);
  if (children) {
    if (children[1] === denied.children) return refusal();
    return json({ value: (subfolders[children[1]!] ?? []).map(folderInfo) });
  }
  if (path === "/me/mailFolders") {
    return json({
      value: FOLDERS.map((id) => ({
        id,
        displayName: id,
        childFolderCount: subfolders[id]?.length ?? 0,
        unreadItemCount: [...messages.values()].filter((m) => m.folder === id && !m.isRead).length,
        totalItemCount: [...messages.values()].filter((m) => m.folder === id).length,
      })),
    });
  }
  if (path === "/me/outlook/masterCategories") {
    return json({ value: [{ id: "c1", displayName: "Finance", color: "preset4" }] });
  }

  const delta = /^\/me\/mailFolders\/([a-z]+)\/messages\/delta$/.exec(path);
  if (delta) {
    const folder = delta[1]!;
    if (folder === denied.delta) return refusal();
    const since = Number(url.searchParams.get("since") ?? -1);
    const link = (v: number) =>
      `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages/delta?since=${v}`;
    if (since >= 0 && expired.delete(folder)) {
      return json({ error: { code: "SyncStateNotFound", message: "Expired." } }, 410);
    }
    if (since >= 0 && lagging.has(folder))
      return json({ value: [], "@odata.deltaLink": link(since) });
    if (since < 0 && listing.pageSize) {
      const skip = Number(url.searchParams.get("skip") ?? 0);
      if (listing.failAt?.folder === folder && listing.failAt.skip === skip) {
        return json({ error: { code: "ErrorInternalServerError", message: "Test failure." } }, 500);
      }
      const all = [...messages.values()]
        .filter((m) => m.folder === folder)
        .sort((a, b) => a.id.localeCompare(b.id));
      const end = skip + listing.pageSize;
      const removedHere = (listing.removedAt?.(folder, skip) ?? []).map((id) => ({
        id,
        "@removed": { reason: "deleted" },
      }));
      return json({
        value: [...all.slice(skip, end).map(resource), ...removedHere],
        ...(end < all.length
          ? {
              "@odata.nextLink": `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages/delta?skip=${end}`,
            }
          : { "@odata.deltaLink": link(version) }),
      });
    }
    const present = [...messages.values()]
      .filter((m) => m.folder === folder && m.version > since)
      .map((m) =>
        since >= 0 && sparseDeltas
          ? { id: m.id, parentFolderId: m.folder, isRead: m.isRead }
          : resource(m),
      );
    const removed =
      since < 0
        ? []
        : leftFolder
            .filter((l) => l.folder === folder && l.version > since)
            .map((l) => ({ id: l.id, "@removed": { reason: "deleted" } }));
    return json({
      value: [...present, ...removed],
      "@odata.deltaLink": `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages/delta?since=${version}`,
    });
  }

  const list = /^\/me\/mailFolders\/([a-z]+)\/messages$/.exec(path);
  const search = url.searchParams.get("$search");
  if (search) searches.push({ path, search });
  const asListed = (m: Message) =>
    search && restIds ? { ...resource(m), id: restIdOf(m) } : resource(m);
  if (list) {
    return json({
      value: [...messages.values()]
        .filter((m) => m.folder === list[1])
        .sort((a, b) => b.date - a.date)
        .map(asListed),
    });
  }
  if (path === "/me/translateExchangeIds") {
    if (failedTranslations) {
      return json({ error: { code: "ErrorInternalServerError", message: "Test failure." } }, 500);
    }
    const { inputIds } = readTranslation(body);
    return json({
      value: inputIds.map((id) => {
        const m = isRest(id) ? byRestId(id) : undefined;
        return m ? { sourceId: id, targetId: m.id } : { sourceId: id };
      }),
    });
  }
  if (path === "/me/messages") {
    const conversation = /conversationId eq '([^']+)'/.exec(url.searchParams.get("$filter") ?? "");
    return json({
      value: [...messages.values()]
        .filter((m) => !conversation || m.conversationId === conversation[1])
        .map(asListed),
    });
  }

  const purge = /^\/me\/messages\/([^/]+)\/permanentDelete$/.exec(path);
  if (purge) {
    const id = decodeURIComponent(purge[1]!);
    if (!messages.has(id)) return notFound();
    if (RECOVERABLE.has(messages.get(id)!.folder)) {
      return json(
        { error: { code: "ErrorCannotDeleteObject", message: "Object cannot be deleted." } },
        403,
      );
    }
    remove(id);
    return json({});
  }

  const junk = /^\/me\/messages\/([^/]+)\/(markAsJunk|markAsNotJunk)$/.exec(path);
  if (junk && url.pathname.startsWith("/beta/")) {
    const m = messages.get(decodeURIComponent(junk[1]!));
    if (!m) return notFound();
    move(m.id, junk[2] === "markAsJunk" ? "junkemail" : "inbox");
    return json(resource(m));
  }

  const source = /^\/me\/messages\/([^/]+)\/\$value$/.exec(path);
  if (source) {
    const m = messages.get(decodeURIComponent(source[1]!));
    if (!m) return notFound();
    return new Response(
      `Subject: ${m.subject}\r\nContent-Type: text/plain\r\n\r\n${m.body ?? "Body."}\r\n`,
    );
  }

  const one = /^\/me\/messages\/([^/]+)(\/move)?$/.exec(path);
  if (one) {
    const asked = decodeURIComponent(one[1]!);
    if (isRest(asked)) {
      const m = byRestId(asked);
      return m && method === "GET" ? json({ ...resource(m), id: asked }) : notFound();
    }
    const m = messages.get(asked);
    if (!m) return notFound();
    if (method === "GET" && m.id === denied.message) return refusal();
    if (method === "GET" && failedReads)
      return json({ error: { code: "ErrorInternalServerError", message: "Test failure." } }, 500);
    if (one[2]) {
      move(m.id, readMove(body).destinationId);
      return json(resource(m));
    }
    if (method === "PATCH") {
      const patch = readPatch(body);
      if (patch.isRead !== undefined) m.isRead = patch.isRead;
      if (patch.flag) m.flagged = patch.flag.flagStatus === "flagged";
      if (patch.categories) m.categories = patch.categories;
      if (patch.subject !== undefined) {
        m.subject = patch.subject;
      }
      m.version = ++version;
    }
    if (method === "DELETE") {
      remove(m.id);
      return new Response(null, { status: 204 });
    }
    return json(resource(m));
  }
  return json({ error: { code: "NotInThisTest", message: path } }, 400);
}

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
  if (url.host !== "graph.microsoft.com") return json({ error: "not in this test" }, 404);
  const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  if (url.pathname === "/v1.0/$batch") {
    const requests = readBatch(body).requests;
    const responses = await Promise.all(
      requests.map(async (r) => {
        const answer = handle(
          r.method,
          new URL(`https://graph.microsoft.com/v1.0${r.url}`),
          r.body,
        );
        const text = await answer.text();
        return { id: r.id, status: answer.status, body: text ? JSON.parse(text) : undefined };
      }),
    );
    return json({ responses });
  }
  return handle(init?.method ?? "GET", url, body);
}

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < (vi.isFakeTimers() ? 800 : 400); i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function withRetries(sync: () => Promise<void>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const running = sync();
    await vi.advanceTimersByTimeAsync(8000);
    await running;
  } finally {
    vi.useRealTimers();
  }
}

async function boot() {
  const { setPlatform } = await import("@otter/runtime/platform");
  const { startCore } = await import("../index.ts");
  const mailSync = await import("@otter/extension-mail/core/sync/mail-sync");
  const mailStore = await import("@otter/extension-mail/core/storage/mail-store");
  const { providerFor } = await import("@otter/extension-mail/core/providers/index");

  const files = new Map<string, Uint8Array>([
    ["accounts.json", new TextEncoder().encode(JSON.stringify([account]))],
  ]);
  const database = new DatabaseSync(":memory:") as unknown as SqlDatabase;
  const unused = () => {
    throw new Error("Not in this test.");
  };
  const platform: Platform = {
    kind: "web",
    appVersion: "test",
    log: () => {},
    database: () => database,
    files: {
      read: async (path) => files.get(path) ?? null,
      write: async (path, data) => {
        files.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
      },
      remove: async (path) => {
        files.delete(path);
      },
      list: async () => [],
    },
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
    microsoft: {
      available: async () => true,
      load: async () => {},
      addAccount: unused,
      cancelSignIn: () => {},
      isSignedIn: (accountId) => accountId === account.id,
      getAccessToken: async () => "token",
      getIdToken: unused,
      removeTokens: async () => {},
    },
    connect: unused,
    relayUrl: "http://relay.test",
    relaySession: "bearer",
    broadcast: () => {},
    notify: ({ body }) => notified.push(body ?? ""),
    setUnreadCount: () => {},
    onResume: () => () => {},

    offlineDownloads: false,
  };

  setPlatform(platform);
  const backend = await startCore(platform);
  onTestFinished(backend.shutdown);
  const status = async () => await Effect.runPromise(mailSync.getSyncStatus(account.id));
  const labelsOf = async (id: string) =>
    (await Effect.runPromise(mailStore.getAllMessageLabels(account.id))).get(id);
  const sync = async () => {
    mailSync.syncAccount(account.id, { force: true, trigger: "push" });
    expect((await status()).syncing).toBe(true);
    await until(async () => !(await status()).syncing, "a sync");
  };
  const { invoke } = backend;
  return { mailStore, status, labelsOf, sync, invoke, provider: providerFor(account.id) };
}

beforeEach(() => {
  messages = new Map();
  version = 0;
  leftFolder = [];
  writes = [];
  searches = [];
  notified = [];
  sparseDeltas = false;
  failedReads = false;
  denied = { status: 403 };
  subfolders = {};
  expired = new Set();
  lagging = new Set();
  listing = {};
  restIds = false;
  restPrefix = "AAMk";
  recoverableKnown = true;
  failedTranslations = false;
  failures = [];
  created = 0;
  vi.stubGlobal("fetch", fakeFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Real background syncs: well under a second alone, seconds on a busy CI runner.
describe("Outlook sync", { timeout: 15_000 }, () => {
  it("keeps unfamiliar folder data while advancing readable deltas", async () => {
    const { status, sync, mailStore, labelsOf } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    const key = `outlookDelta:${account.id}`;
    const delta = JSON.parse((await Effect.runPromise(mailStore.getKv(key)))!);
    delta.inbox.extra = "kept";
    delta.future = { version: 2 };
    await Effect.runPromise(mailStore.setKv(key, JSON.stringify(delta)));
    deliver("next", "inbox");
    await sync();
    expect(await labelsOf("next")).toContain("INBOX");
    const updated = JSON.parse((await Effect.runPromise(mailStore.getKv(key)))!);
    expect(updated.inbox.link).not.toBe(delta.inbox.link);
    expect(updated.inbox.extra).toBe("kept");
    expect(updated.future).toEqual({ version: 2 });
  });

  it("lists every folder of a new mailbox, as labels", async () => {
    deliver("a", "inbox", { flagged: true, categories: ["Finance"] });
    deliver("b", "archive", { isRead: true, importance: "high" });
    deliver("c", "sentitems", { isRead: true });
    deliver("d", "junkemail");

    const { status, labelsOf, mailStore } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    expect((await labelsOf("a"))?.sort()).toEqual([
      "INBOX",
      "STARRED",
      "UNREAD",
      "category:Finance",
    ]);
    expect((await labelsOf("b"))?.sort()).toEqual(["ARCHIVE", "IMPORTANT"]);
    expect(await labelsOf("c")).toEqual(["SENT"]);
    expect((await labelsOf("d"))?.sort()).toEqual(["SPAM", "UNREAD"]);
    const labels = await Effect.runPromise(mailStore.getLabels(account.id));
    expect(labels.find((l) => l.id === "category:Finance")).toMatchObject({
      name: "Finance",
      type: "user",
      color: { backgroundColor: expect.any(String) },
    });
    expect(labels.find((l) => l.id === "INBOX")).toMatchObject({ type: "system", unread: 1 });
    expect(labels.find((l) => l.id === "ARCHIVE")).toMatchObject({
      type: "system",
      total: 1,
      unread: 0,
    });
  });

  it("skips a folder Outlook refuses instead of signing the mailbox out", async () => {
    denied.delta = "junkemail";
    deliver("a", "inbox");
    deliver("b", "archive", { isRead: true });
    deliver("d", "junkemail");

    const { status, labelsOf, sync } = await boot();
    await until(async () => !!(await labelsOf("b")) && !(await status()).syncing, "the first sync");
    expect(await status()).toMatchObject({ signInNeeded: false, error: null, fullSyncDone: false });
    expect(await labelsOf("a")).toContain("INBOX");
    expect(await labelsOf("d")).toBeUndefined();

    deliver("e", "inbox");
    await sync();
    expect(await status()).toMatchObject({ signInNeeded: false, error: null });
    expect(await labelsOf("e")).toContain("INBOX");
  });

  it("still signs the mailbox out when a folder answers 401", async () => {
    denied = { delta: "junkemail", status: 401 };
    deliver("a", "inbox");

    const { status } = await boot();
    await until(async () => (await status()).signInNeeded, "the sign-out");
  });

  it("keeps a folder's subfolders and their mail when Outlook won't list them", async () => {
    subfolders = { inbox: ["projects"] };
    deliver("p", "projects");

    const { status, labelsOf, sync } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    expect(await labelsOf("p")).toContain("folder:projects");

    denied.children = "inbox";
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 5 * 60_000);
    deliver("q", "inbox");
    await sync();
    expect(await status()).toMatchObject({ signInNeeded: false, error: null });
    expect(await labelsOf("p")).toContain("folder:projects");
  });

  it("files subfolders Outlook won't list under their parent's new place", async () => {
    subfolders = { inbox: ["proj"], proj: ["sub"] };
    deliver("s", "sub");

    const { status, labelsOf, sync } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    expect(await labelsOf("s")).toContain("folder:sub");

    subfolders = { deleteditems: ["proj"], proj: ["sub"] };
    denied.children = "proj";
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 5 * 60_000);
    await sync();
    expect(await labelsOf("s")).toContain("TRASH");
    expect(await labelsOf("s")).not.toContain("folder:sub");
  });

  it("counts subfolders Outlook won't list from the cache", async () => {
    subfolders = { inbox: ["projects"] };
    deliver("p", "projects");

    const { status, sync, mailStore } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    denied.children = "inbox";
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    now += 5 * 60_000;
    await sync();
    deliver("p2", "projects");
    now += 1000;
    await sync();
    now += 5 * 60_000;
    await sync();
    expect(
      (await Effect.runPromise(mailStore.getLabels(account.id))).find(
        (l) => l.id === "folder:projects",
      ),
    ).toMatchObject({
      total: 2,
      unread: 2,
    });
    clock.mockRestore();
  });

  it("fails a write to a message Outlook won't let it read, rather than skip it", async () => {
    deliver("x", "inbox");
    const { status, provider } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    denied.message = "x";
    await expect(
      Effect.runPromise(provider.modifyMessage(account.id, "x", { removeLabelIds: ["UNREAD"] })),
    ).rejects.toThrow(/403/);
  });

  it("syncs a folder on when one of its messages can't be read", async () => {
    deliver("x", "archive");

    const { status, labelsOf, sync } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    denied.message = "x";
    messages.get("x")!.version = ++version;
    deliver("y", "archive");
    await sync();
    expect(await status()).toMatchObject({ signInNeeded: false, error: null });
    expect(await labelsOf("y")).toContain("ARCHIVE");
  });

  it("follows each folder's delta: new mail, moves and deletions", async () => {
    deliver("a", "inbox");
    deliver("b", "inbox");
    deliver("c", "archive");
    const { status, labelsOf, sync } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    sparseDeltas = true;
    deliver("new", "inbox", { date: (await status()).lastSyncAt! + 1 });
    move("a", "archive");
    remove("c");
    await sync();

    expect(await labelsOf("new")).toEqual(["INBOX", "UNREAD"]);
    expect(notified).toEqual(["Subject new"]);
    expect((await labelsOf("a"))?.sort()).toEqual(["ARCHIVE", "UNREAD"]);
    expect(await labelsOf("c")).toBeUndefined();
    expect(await labelsOf("b")).toEqual(["INBOX", "UNREAD"]);
  });

  describe("a conversation moved in Outlook into a nested folder", () => {
    const setUp = () => {
      subfolders = { inbox: ["projects"] };
      const date = Date.parse("2026-11-01T08:00:00Z");
      deliver("c1", "inbox", { conversationId: "conv-x", date });
      deliver("c2", "sentitems", { conversationId: "conv-x", date: date + 60_000 });
      deliver("c3", "inbox", { conversationId: "conv-x", date: date + 120_000 });
      deliver("k1", "inbox");
      deliver("k2", "inbox");
    };
    const moveAll = () => ["c1", "c2", "c3"].forEach((id) => move(id, "projects"));

    async function shown(booted: Awaited<ReturnType<typeof boot>>) {
      const { mailStore, invoke } = booted;
      const thread = (await invoke("gmail:getThread", {
        accountId: account.id,
        threadId: "conv-x",
      })) as { id: string; labelIds: string[] }[];
      return {
        ids: thread.map((m) => m.id).sort(),
        badges: [...new Set(thread.flatMap((m) => m.labelIds))].filter(
          (l) => l === "INBOX" || l === "SENT" || l.startsWith("folder:"),
        ),
        inInbox: (
          await Effect.runPromise(mailStore.getThreadsPage(account.id, "INBOX", 0, 50))
        ).messages.some((m) => m.threadId === "conv-x"),
        inboxTotal: (await Effect.runPromise(mailStore.getLabels(account.id))).find(
          (l) => l.id === "INBOX",
        )?.total,
        cached: await Effect.runPromise(mailStore.countAllMessages(account.id)),
      };
    }

    it("shows only the destination once sync follows the move, in an open reader too", async () => {
      setUp();
      const booted = await boot();
      const { status, sync } = booted;
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );
      expect((await shown(booted)).badges.sort()).toEqual(["INBOX", "SENT"]);

      const revision = (await status()).revision;
      moveAll();
      await sync();
      expect((await status()).revision).toBeGreaterThan(revision);
      expect(await shown(booted)).toEqual({
        ids: ["c1", "c2", "c3"],
        badges: ["folder:projects"],
        inInbox: false,
        inboxTotal: 2,
        cached: 5,
      });
    });

    it("keeps the Inbox badge while one message is still there", async () => {
      setUp();
      const booted = await boot();
      const { status, sync } = booted;
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      move("c1", "projects");
      move("c2", "projects");
      await sync();
      const after = await shown(booted);
      expect(after.badges.sort()).toEqual(["INBOX", "folder:projects"]);
      expect(after).toMatchObject({ inInbox: true, inboxTotal: 3, cached: 5 });
    });

    it.each([
      ["the source's removals first", ["projects"]],
      ["the destination's additions first", ["inbox", "sentitems"]],
    ])("converges without duplicates with %s", async (_, behind) => {
      setUp();
      const booted = await boot();
      const { status, sync } = booted;
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      lagging = new Set(behind);
      moveAll();
      await sync();
      expect(await shown(booted)).toMatchObject({ ids: ["c1", "c2", "c3"], cached: 5 });

      lagging.clear();
      await sync();
      expect(await shown(booted)).toEqual({
        ids: ["c1", "c2", "c3"],
        badges: ["folder:projects"],
        inInbox: false,
        inboxTotal: 2,
        cached: 5,
      });
    });

    it("converges after Outlook expired the deltas, reconciling only once a listing completes", async () => {
      setUp();
      deliver("gone", "inbox");
      const booted = await boot();
      const { status, sync, labelsOf } = booted;
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      expired = new Set(["inbox", "sentitems", "projects"]);
      moveAll();
      remove("gone");
      listing = { pageSize: 1, failAt: { folder: "inbox", skip: 1 } };
      await withRetries(sync);
      await until(
        async () => (await status()).error != null && !(await status()).syncing,
        "the interrupted listing",
      );
      listing.failAt = undefined;

      expect(await labelsOf("gone")).toContain("INBOX");
      expect(await labelsOf("k2")).toContain("INBOX");
      expect((await shown(booted)).cached).toBe(6);

      const now = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => now + 60 * 60_000);
      await sync();
      await until(
        async () => (await labelsOf("gone")) === undefined && !(await status()).syncing,
        "the listing",
      );
      expect(await shown(booted)).toEqual({
        ids: ["c1", "c2", "c3"],
        badges: ["folder:projects"],
        inInbox: false,
        inboxTotal: 2,
        cached: 5,
      });
      expect(await labelsOf("k1")).toContain("INBOX");
      expect(await labelsOf("k2")).toContain("INBOX");
    });

    it("refiles mail moved away while its folder was being listed again", async () => {
      setUp();
      const booted = await boot();
      const { status, sync, labelsOf } = booted;
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      expired = new Set(["inbox"]);
      lagging = new Set(["projects"]);
      listing = {
        pageSize: 1,
        removedAt: (folder, skip) => {
          if (folder !== "inbox" || skip !== 1) return [];
          move("c1", "projects");
          return ["c1"];
        },
      };
      await sync();
      await until(
        async () =>
          !(await status()).syncing && (await labelsOf("c1"))?.includes("folder:projects") === true,
        "the listing",
      );
      expect(await labelsOf("c1")).not.toContain("INBOX");
      expect((await shown(booted)).cached).toBe(5);
    });

    it("refreshes known messages when a destination is listed again", async () => {
      setUp();
      const booted = await boot();
      const { status, sync, labelsOf } = booted;
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      expired = new Set(["projects"]);
      lagging = new Set(["inbox", "sentitems"]);
      moveAll();
      await sync();
      await until(
        async () => !(await status()).syncing && !(await labelsOf("c1"))?.includes("INBOX"),
        "the destination's listing",
      );
      expect(await shown(booted)).toMatchObject({ badges: ["folder:projects"], cached: 5 });
    });
  });

  describe("regular ids from Outlook's search", () => {
    const restRows = async (mailStore: Awaited<ReturnType<typeof boot>>["mailStore"]) =>
      await Effect.runPromise(mailStore.getMessageIdsWithPrefix(account.id, "AAMk"));

    it("caches search results under their immutable ids, so a later move leaves no copy behind", async () => {
      deliver("h1", "inbox", { conversationId: "conv-h" });
      deliver("h2", "inbox", { conversationId: "conv-h" });
      subfolders = { inbox: ["closures"] };
      const { status, sync, invoke, mailStore, labelsOf } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      restIds = true;
      const result = (await invoke("gmail:search", { q: "hera", accountIds: [account.id] })) as {
        messages: { id: string }[];
      };
      expect(result.messages.map((m) => m.id)).not.toContainEqual(expect.stringMatching(/^AAMk/));
      expect(await restRows(mailStore)).toEqual([]);

      move("h1", "closures");
      move("h2", "closures");
      await sync();
      expect(await restRows(mailStore)).toEqual([]);
      expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(2);
      expect(await labelsOf("h1")).toEqual(["folder:closures", "UNREAD"]);
      expect(
        (
          await Effect.runPromise(mailStore.getThreadsPage(account.id, "INBOX", 0, 10))
        ).messages.map((m) => m.threadId),
      ).not.toContain("conv-h");
    });

    it("keeps syncing when the repair fails, and keeps copies it can't replace", async () => {
      deliver("live", "inbox");
      deliver("locked", "inbox");
      const { status, sync, mailStore, labelsOf } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );
      const copies = await Promise.all(
        ["live", "locked"].map(async (id) => ({
          ...(await Effect.runPromise(mailStore.getThreadMessages(account.id, `conv-${id}`)))[0]!,
          id: `AAMk.inbox.${id}`,
        })),
      );
      await Effect.runPromise(
        mailStore.applyHistoryChanges(account.id, [{ kind: "deleted", id: "locked" }]),
      );
      await Effect.runPromise(mailStore.upsertMessages(account.id, copies));

      failedTranslations = true;
      deliver("new", "inbox");
      const before = (await status()).lastSyncAt!;
      const clock = vi.spyOn(Date, "now").mockReturnValue(before);
      try {
        await withRetries(sync);
        expect((await status()).lastSyncAt).toBe(before);
      } finally {
        clock.mockRestore();
      }
      expect((await status()).error).toBeNull();
      expect(await labelsOf("new")).toEqual(["INBOX", "UNREAD"]);
      expect(await restRows(mailStore)).toHaveLength(2);

      failedTranslations = false;
      denied.message = "locked";
      await sync();
      expect(await restRows(mailStore)).toEqual(["AAMk.inbox.locked"]);
      expect(await labelsOf("live")).toEqual(["INBOX", "UNREAD"]);
    });

    it("translates the AQMk ids of personal Outlook accounts too", async () => {
      deliver("h1", "inbox");
      const { status, invoke, mailStore } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      restIds = true;
      restPrefix = "AQMk";
      await invoke("gmail:search", { q: "hera", accountIds: [account.id] });
      expect(
        await Effect.runPromise(mailStore.getMessageIdsWithPrefix(account.id, "AQMk")),
      ).toEqual([]);
      expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(1);
    });

    it("leaves mail in folders sync skips out of search and conversation actions", async () => {
      deliver("held", "outbox", { conversationId: "conv-o", fromMe: true });
      deliver("reply", "inbox", { conversationId: "conv-o" });
      const { status, invoke, labelsOf } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      await invoke("gmail:search", { q: "subject", accountIds: [account.id] });
      expect(await labelsOf("held")).toBeUndefined();

      await invoke("gmail:trashThread", { accountId: account.id, threadId: "conv-o" });
      expect(messages.get("held")!.folder).toBe("outbox");
      expect(messages.get("reply")!.folder).toBe("deleteditems");
    });

    it("repairs copies an earlier search cached under regular ids", async () => {
      deliver("live", "inbox");
      deliver("moved", "inbox");
      deliver("uncached", "inbox");
      deliver("kept", "inbox");
      subfolders = { inbox: ["closures"] };
      const { status, sync, mailStore, labelsOf } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      const copy = async (id: string, folder: string) => ({
        ...(await Effect.runPromise(mailStore.getThreadMessages(account.id, `conv-${id}`)))[0]!,
        id: `AAMk.${folder}.${id}`,
      });
      const stale = [
        await copy("live", "inbox"),
        await copy("moved", "inbox"),
        await copy("uncached", "inbox"),
      ];
      await Effect.runPromise(
        mailStore.applyHistoryChanges(account.id, [{ kind: "deleted", id: "uncached" }]),
      );
      await Effect.runPromise(mailStore.upsertMessages(account.id, stale));
      move("moved", "closures");
      lagging = new Set(["inbox", "closures"]);

      await sync();
      expect(await restRows(mailStore)).toEqual([]);
      expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(4);
      expect(await labelsOf("live")).toEqual(["INBOX", "UNREAD"]);
      expect(await labelsOf("uncached")).toEqual(["INBOX", "UNREAD"]);
      expect(await labelsOf("kept")).toEqual(["INBOX", "UNREAD"]);
      expect(
        (await Effect.runPromise(mailStore.getLabels(account.id))).find((l) => l.id === "INBOX")
          ?.total,
      ).toBe(4);
    });
  });

  it("reads a draft's body again once it's edited elsewhere, under the same id", async () => {
    deliver("draft", "drafts", { draft: true, fromMe: true, body: "" });
    const { status, sync, invoke } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    const open = () =>
      invoke("gmail:getMessage", { accountId: account.id, messageId: "draft" }) as Promise<{
        bodyText: string | null;
      }>;
    expect((await open()).bodyText?.trim()).toBe("");

    Object.assign(messages.get("draft")!, { body: "Hi Amin", version: ++version });
    await sync();
    expect((await open()).bodyText?.trim()).toBe("Hi Amin");
  });

  describe("mail Outlook deleted into Recoverable Items", () => {
    it("drops a draft deleted after sending, which Graph can still read", async () => {
      deliver("draft", "drafts", { conversationId: "conv-r" });
      const { status, sync, labelsOf } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );
      expect(await labelsOf("draft")).toContain("DRAFT");

      deliver("sent", "sentitems", { conversationId: "conv-r" });
      move("draft", "recoverableitemspurges");
      await sync();
      expect(await labelsOf("draft")).toBeUndefined();
      expect(await labelsOf("sent")).toContain("SENT");
    });

    it("finds Recoverable Items for a mailbox read before, and drops what it cached from there", async () => {
      recoverableKnown = false;
      deliver("draft", "drafts");
      const { status, sync, labelsOf, mailStore, provider } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      move("draft", "recoverableitemspurges");
      await sync();
      expect(await labelsOf("draft")).toEqual(["folder:recoverableitemspurges", "UNREAD"]);

      // A second folder read starts a one-hour cooldown for unnamed Recoverable Items.
      // Trigger it explicitly so background reads cannot change which retry we exercise.
      await Effect.runPromise(provider.listLabels(account.id));
      recoverableKnown = true;
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 5 * 60_000);
      await sync();
      expect(await labelsOf("draft")).toContain("folder:recoverableitemspurges");

      clock.mockReturnValue(now + 60 * 60_000);
      await sync();
      expect(await labelsOf("draft")).toBeUndefined();
      expect(
        (await Effect.runPromise(mailStore.getLabels(account.id))).map((l) => l.id),
      ).not.toContain("folder:recoverableitemspurges");
    });

    it("discards a draft deleted elsewhere, which Graph still reads but won't delete again", async () => {
      deliver("draft", "drafts", { conversationId: "conv-x", draft: true, fromMe: true });
      const { status, labelsOf, invoke } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      messages.get("draft")!.folder = "recoverableitemsdeletions";
      await invoke("gmail:discardThreadDrafts", { accountId: account.id, messageId: "draft" });
      expect(await labelsOf("draft")).toBeUndefined();
      expect(writes.filter((w) => w.path.startsWith("/me/messages/draft"))).toEqual([]);
    });

    it("doesn't bring a discarded draft back when it's opened again", async () => {
      deliver("draft", "drafts", { conversationId: "conv-x", draft: true, fromMe: true });
      const { status, labelsOf, invoke } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      messages.get("draft")!.folder = "recoverableitemsdeletions";
      await invoke("gmail:discardThreadDrafts", { accountId: account.id, messageId: "draft" });
      expect(
        await invoke("gmail:getMessage", { accountId: account.id, messageId: "draft" }),
      ).toBeNull();
      expect(await labelsOf("draft")).toBeUndefined();
    });

    it("discards a deleted draft left in Drafts when Outlook won't name Recoverable Items", async () => {
      recoverableKnown = false;
      deliver("draft", "drafts", { conversationId: "conv-x", draft: true, fromMe: true });
      const { status, sync, labelsOf, invoke } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      move("draft", "recoverableitemspurges");
      await sync();
      expect(await labelsOf("draft")).toContain("DRAFT");
      await invoke("gmail:discardThreadDrafts", { accountId: account.id, messageId: "draft" });
      expect(await labelsOf("draft")).toBeUndefined();
      expect(writes.filter((w) => w.path.startsWith("/me/messages/draft"))).toEqual([]);
    });

    it("still discards a live draft moved into a folder made since the last listing", async () => {
      deliver("draft", "drafts", { conversationId: "conv-x", draft: true, fromMe: true });
      const { status, invoke } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the first sync",
      );

      subfolders = { inbox: ["newfolder"] };
      messages.get("draft")!.folder = "newfolder";
      await invoke("gmail:discardThreadDrafts", { accountId: account.id, messageId: "draft" });
      expect(messages.get("draft")?.folder).toBe("deleteditems");
    });
  });

  it("keeps headers, conversation and list position when marking read produces a sparse delta", async () => {
    const latest = deliver("latest", "inbox", {
      date: Date.parse("2026-10-13T08:00:00Z"),
      flagged: true,
      categories: ["Finance"],
    });
    deliver("older", "inbox", { date: latest.date - 60_000 });
    const { status, provider, mailStore, sync } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    const before = (
      await Effect.runPromise(mailStore.getThreadsPage(account.id, "INBOX", 0, 10))
    ).messages.find((m) => m.id === "latest")!;
    await Effect.runPromise(
      mailStore.upsertMessageDetail(account.id, {
        ...before,
        bodyText: "Cached message body",
        bodyHtml: "<p>Cached message body</p>",
        attachments: [],
      }),
    );
    sparseDeltas = true;
    await Effect.runPromise(
      provider.modifyThread(account.id, latest.conversationId, { removeLabelIds: ["UNREAD"] }),
    );
    await sync();
    expect(await Effect.runPromise(mailStore.getMessageDetail(account.id, "latest"))).toMatchObject(
      {
        subject: before.subject,
        date: before.date,
        threadId: before.threadId,
        fromEmail: before.fromEmail,
        unread: false,
        starred: true,
        labelIds: expect.arrayContaining(["INBOX", "STARRED", "category:Finance"]),
        bodyText: "Cached message body",
      },
    );
    expect(
      (await Effect.runPromise(mailStore.getAllMessageLabels(account.id))).get("latest"),
    ).not.toContain("UNREAD");
    expect(
      (await Effect.runPromise(mailStore.getThreadsPage(account.id, "INBOX", 0, 10))).messages.map(
        (m) => m.id,
      ),
    ).toEqual(["latest", "older"]);
    expect(notified).toEqual([]);
  });

  it("keeps the cache and delta cursor intact when resolving a sparse update fails", async () => {
    deliver("a", "inbox");
    const { status, provider, mailStore, sync } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    const before = (await Effect.runPromise(mailStore.getThreadsPage(account.id, "INBOX", 0, 10)))
      .messages;
    const cursor = await Effect.runPromise(mailStore.getKv(`outlookDelta:${account.id}`));
    sparseDeltas = true;
    await Effect.runPromise(
      provider.modifyMessage(account.id, "a", { removeLabelIds: ["UNREAD"] }),
    );
    failedReads = true;
    await expect(
      Effect.runPromise(
        provider.sync(account.id, {
          update: () => {},
          assertActive: () => {},
          bumpRevision: () => {},
          newMail: () => Effect.void,
        }),
      ),
    ).rejects.toThrow("Test failure");
    expect(await Effect.runPromise(mailStore.getKv(`outlookDelta:${account.id}`))).toBe(cursor);
    expect(
      (await Effect.runPromise(mailStore.getThreadsPage(account.id, "INBOX", 0, 10))).messages,
    ).toEqual(before);
    failedReads = false;
    await sync();
    expect(
      (await Effect.runPromise(mailStore.getThreadsPage(account.id, "INBOX", 0, 10))).messages[0],
    ).toMatchObject({
      subject: "Subject a",
      unread: false,
    });
  });

  it("turns label changes into Graph's writes", async () => {
    deliver("in", "inbox", { conversationId: "t" });
    deliver("sent", "sentitems", { conversationId: "t", isRead: true });
    const { status, provider } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    writes = [];

    await Effect.runPromise(provider.modifyThread(account.id, "t", { removeLabelIds: ["INBOX"] }));
    expect(messages.get("in")?.folder).toBe("archive");
    expect(messages.get("sent")?.folder).toBe("sentitems");

    await Effect.runPromise(
      provider.modifyMessage(account.id, "in", {
        addLabelIds: ["STARRED", "category:Finance"],
        removeLabelIds: ["UNREAD"],
      }),
    );
    expect(messages.get("in")).toMatchObject({
      flagged: true,
      isRead: true,
      categories: ["Finance"],
    });

    await Effect.runPromise(provider.trashThread(account.id, "t"));
    expect(messages.get("in")?.folder).toBe("deleteditems");
    expect(messages.get("sent")?.folder).toBe("deleteditems");
    await Effect.runPromise(provider.untrashThread(account.id, "t"));
    expect(messages.get("in")?.folder).toBe("inbox");
    expect(messages.get("sent")?.folder).toBe("sentitems");
  });

  it("junks the way Outlook does, blocking the sender, and moves when Graph refuses", async () => {
    deliver("in", "inbox", { conversationId: "t" });
    deliver("sent", "sentitems", { conversationId: "t", isRead: true });
    const { status, provider } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    writes = [];

    await Effect.runPromise(
      provider.modifyThread(account.id, "t", {
        addLabelIds: ["SPAM"],
        removeLabelIds: ["INBOX"],
      }),
    );
    expect(writes).toEqual([
      { method: "POST", path: "/me/messages/in/markAsJunk", body: { moveToJunk: true } },
    ]);
    expect(messages.get("in")?.folder).toBe("junkemail");
    expect(messages.get("sent")?.folder).toBe("sentitems");

    writes = [];
    await Effect.runPromise(
      provider.modifyThread(account.id, "t", {
        addLabelIds: ["INBOX"],
        removeLabelIds: ["SPAM"],
      }),
    );
    expect(writes).toEqual([
      { method: "POST", path: "/me/messages/in/markAsNotJunk", body: { moveToInbox: true } },
    ]);
    expect(messages.get("in")?.folder).toBe("inbox");

    failures.push({ method: "POST", suffix: "/markAsJunk", status: 404 });
    await Effect.runPromise(provider.modifyMessage(account.id, "in", { addLabelIds: ["SPAM"] }));
    expect(messages.get("in")?.folder).toBe("junkemail");
  });

  it("archives from the app: the inbox's mail lands in the Archive at once, and undo brings it back", async () => {
    deliver("in", "inbox", { conversationId: "t" });
    deliver("sent", "sentitems", { conversationId: "t", isRead: true });
    const { status, labelsOf, invoke, mailStore, sync } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    writes = [];

    await invoke("gmail:modifyThread", {
      accountId: account.id,
      threadId: "t",
      removeLabelIds: ["INBOX"],
    });
    expect(writes).toEqual([
      { method: "POST", path: "/me/messages/in/move", body: { destinationId: "archive" } },
    ]);
    expect(messages.get("in")?.folder).toBe("archive");
    expect(messages.get("sent")?.folder).toBe("sentitems");
    expect((await labelsOf("in"))?.sort()).toEqual(["ARCHIVE", "UNREAD"]);
    expect(await labelsOf("sent")).toEqual(["SENT"]);
    const listed = async (labelId: string) =>
      (await Effect.runPromise(mailStore.getThreadsPage(account.id, labelId, 0, 10))).messages.map(
        (m) => m.threadId,
      );
    expect(await listed("ARCHIVE")).toEqual(["t"]);
    expect(await listed("INBOX")).toEqual([]);
    await sync();
    expect((await labelsOf("in"))?.sort()).toEqual(["ARCHIVE", "UNREAD"]);

    await invoke("gmail:modifyThread", {
      accountId: account.id,
      threadId: "t",
      addLabelIds: ["INBOX"],
    });
    expect(messages.get("in")?.folder).toBe("inbox");
    expect(messages.get("sent")?.folder).toBe("sentitems");
    expect((await labelsOf("in"))?.sort()).toEqual(["INBOX", "UNREAD"]);
    expect(await listed("ARCHIVE")).toEqual([]);
  });

  describe("a conversation spread over folders, acted on as Outlook does", () => {
    async function spread() {
      deliver("asked", "inbox", { conversationId: "s" });
      deliver("filed", "archive", { conversationId: "s" });
      deliver("binned", "deleteditems", { conversationId: "s", draft: true, fromMe: true });
      deliver("reply", "sentitems", { conversationId: "s", fromMe: true, isRead: true });
      const booted = await boot();
      await until(
        async () => (await booted.status()).fullSyncDone && !(await booted.status()).syncing,
        "the sync",
      );
      writes = [];
      const folders = () =>
        Object.fromEntries(
          ["asked", "filed", "binned", "reply"].map((id) => [id, messages.get(id)?.folder]),
        );
      return { ...booted, folders };
    }

    it("deletes from the Inbox only what's in the Inbox", async () => {
      const { invoke, folders, labelsOf } = await spread();
      await invoke("gmail:trashThread", { accountId: account.id, threadId: "s", from: "INBOX" });
      expect(folders()).toEqual({
        asked: "deleteditems",
        filed: "archive",
        binned: "deleteditems",
        reply: "sentitems",
      });
      expect(await labelsOf("filed")).toContain("ARCHIVE");
      expect(await labelsOf("reply")).toContain("SENT");
    });

    it("moves to the Inbox only what's in the folder it was moved from", async () => {
      const { invoke, folders, labelsOf } = await spread();
      await invoke("gmail:modifyThread", {
        accountId: account.id,
        threadId: "s",
        addLabelIds: ["INBOX"],
        removeLabelIds: ["ARCHIVE"],
        from: "ARCHIVE",
      });
      expect(folders()).toEqual({
        asked: "inbox",
        filed: "inbox",
        binned: "deleteditems",
        reply: "sentitems",
      });
      expect(await labelsOf("binned")).toContain("TRASH");
    });

    it("junks from the Inbox only the Inbox's senders", async () => {
      const { invoke } = await spread();
      await invoke("gmail:modifyThread", {
        accountId: account.id,
        threadId: "s",
        addLabelIds: ["SPAM"],
        removeLabelIds: ["INBOX"],
        from: "INBOX",
      });
      expect(writes.map((w) => w.path)).toEqual(["/me/messages/asked/markAsJunk"]);
    });

    it("from elsewhere (Flagged, an agent), leaves Deleted Items alone", async () => {
      const { invoke, folders } = await spread();
      await invoke("gmail:modifyThread", {
        accountId: account.id,
        threadId: "s",
        addLabelIds: ["INBOX"],
        from: "STARRED",
      });
      expect(folders()).toEqual({
        asked: "inbox",
        filed: "inbox",
        binned: "deleteditems",
        reply: "sentitems",
      });
    });

    it("restores what was deleted, leaving the discarded draft in Deleted Items", async () => {
      const { invoke, folders } = await spread();
      await invoke("gmail:trashThread", { accountId: account.id, threadId: "s", from: "INBOX" });
      await invoke("gmail:untrashThread", { accountId: account.id, threadId: "s" });
      expect(folders()).toEqual({
        asked: "inbox",
        filed: "archive",
        binned: "deleteditems",
        reply: "sentitems",
      });
    });

    it("lists the conversation in the Inbox without what's in Deleted Items", async () => {
      const { mailStore } = await spread();
      const [row] = (await Effect.runPromise(mailStore.getThreadsPage(account.id, "INBOX", 0, 1)))
        .messages;
      expect(row.threadLabelIds).not.toContain("TRASH");
      expect(row.threadCount).toBe(3);
    });
  });

  it("takes mail out of the Archive, and lists and searches it from Outlook", async () => {
    deliver("old", "archive", { conversationId: "o", subject: "Lunch" });
    const { status, labelsOf, provider } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    expect(
      (await Effect.runPromise(provider.listIds!(account.id, { labelIds: ["ARCHIVE"] }))).ids,
    ).toEqual(["old"]);
    await Effect.runPromise(provider.search!(account.id, "in:archive lunch", undefined, 50));
    expect(searches).toEqual([{ path: "/me/mailFolders/archive/messages", search: '"lunch"' }]);

    await Effect.runPromise(
      provider.modifyThread(account.id, "o", { removeLabelIds: ["ARCHIVE"] }),
    );
    expect(messages.get("old")?.folder).toBe("inbox");
    await Effect.runPromise(provider.modifyThread(account.id, "o", { addLabelIds: ["ARCHIVE"] }));
    expect(messages.get("old")?.folder).toBe("archive");
    expect(await labelsOf("old")).toContain("ARCHIVE");
  });

  it("gives ARCHIVE to archived mail cached before the Archive had a label", async () => {
    deliver("old", "archive", { isRead: true });
    deliver("in", "inbox");
    const { status, labelsOf, mailStore, sync } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    await Effect.runPromise(
      mailStore.applyHistoryChanges(account.id, [
        { kind: "labelsRemoved", id: "old", labelIds: ["ARCHIVE"] },
      ]),
    );
    const key = `outlookDelta:${account.id}`;
    const delta: Record<string, Record<string, unknown>> = readDelta(
      JSON.parse((await Effect.runPromise(mailStore.getKv(key)))!),
    );
    for (const folder of Object.values(delta)) delete folder.label;
    await Effect.runPromise(mailStore.setKv(key, JSON.stringify(delta)));

    await sync();
    expect(await labelsOf("old")).toEqual(["ARCHIVE"]);
    expect((await labelsOf("in"))?.sort()).toEqual(["INBOX", "UNREAD"]);
    expect(
      (await Effect.runPromise(mailStore.getThreadsPage(account.id, "ARCHIVE", 0, 10))).messages,
    ).toHaveLength(1);
  });

  it("shows Outlook's Scheduled folder, where its Snooze keeps mail, as SNOOZED", async () => {
    deliver("later", "scheduled", { conversationId: "s" });
    const { status, labelsOf, provider, mailStore } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    expect(await labelsOf("later")).toContain("SNOOZED");
    expect(
      (await Effect.runPromise(mailStore.getLabels(account.id))).find((l) => l.id === "SNOOZED"),
    ).toMatchObject({
      type: "system",
      total: 1,
    });
    await Effect.runPromise(provider.modifyThread(account.id, "s", { addLabelIds: ["INBOX"] }));
    expect(messages.get("later")?.folder).toBe("inbox");
  });

  it("restores a trashed draft to Drafts, not Sent Items", async () => {
    deliver("draft", "deleteditems", { draft: true, fromMe: true });
    deliver("mine", "deleteditems", { fromMe: true });
    const { status, labelsOf, invoke } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    await invoke("gmail:untrashMessage", { accountId: account.id, messageId: "draft" });
    await invoke("gmail:untrashMessage", { accountId: account.id, messageId: "mine" });
    expect(messages.get("draft")!.folder).toBe("drafts");
    expect(await labelsOf("draft")).toContain("DRAFT");
    expect(messages.get("mine")!.folder).toBe("sentitems");
  });

  it("keeps a draft in Deleted Items a draft, so it never reads as sent", async () => {
    deliver("draft", "deleteditems", { draft: true, fromMe: true });
    const { status, labelsOf } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    expect(await labelsOf("draft")).toEqual(expect.arrayContaining(["TRASH", "DRAFT"]));
  });

  it("repairs a previously collapsed draft and dates drafts by edits, leaving incoming mail on its original day", async () => {
    const shared = { conversationId: "shared", date: Date.UTC(2026, 1, 1) };
    const edited = Date.UTC(2026, 1, 5);
    deliver("incoming", "inbox", { ...shared, modified: edited });
    deliver("first", "drafts", { ...shared, fromMe: true, modified: edited });
    deliver("second", "drafts", { ...shared, fromMe: true, modified: edited - 1000 });
    const { status, sync, mailStore } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    const drafts = async () =>
      (await Effect.runPromise(mailStore.getThreadsPage(account.id, "DRAFT", 0, 10))).messages;
    expect(await drafts()).toMatchObject([
      { id: "first", date: edited },
      { id: "second", date: edited - 1000 },
    ]);
    expect(
      (await Effect.runPromise(mailStore.getThreadsPage(account.id, "INBOX", 0, 10))).messages[0]
        ?.date,
    ).toBe(shared.date);
    const key = "outlookDelta:" + account.id;
    const delta = JSON.parse((await Effect.runPromise(mailStore.getKv(key)))!);
    delete delta.drafts.draftDates;
    await Effect.runPromise(mailStore.setKv(key, JSON.stringify(delta)));
    await Effect.runPromise(mailStore.deleteMessage(account.id, "second"));
    await sync();
    expect((await drafts()).map((m) => m.id)).toEqual(["first", "second"]);
    expect(JSON.parse((await Effect.runPromise(mailStore.getKv(key)))!).drafts.draftDates).toBe(
      true,
    );
  });

  it("keeps both drafts when saving and reloading one reply, and rejects a stale discard", async () => {
    deliver("incoming", "inbox", { conversationId: "shared" });
    deliver("other", "drafts", { conversationId: "shared", fromMe: true });
    const { status, invoke, labelsOf } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    const saved = (await invoke("gmail:saveDraft", {
      accountId: account.id,
      threadId: "shared",
      subject: "Second",
      body: "Plan B",
      to: "fake@example.test",
    })) as { draftId: string; messageId: string };
    expect(messages.get(saved.messageId)?.conversationId).toBe("shared");
    await expect(
      invoke("gmail:loadDraftVersion", {
        accountId: account.id,
        draftId: saved.draftId,
        messageId: "other",
      }),
    ).rejects.toThrow(/changed/);
    expect(await labelsOf(saved.messageId)).toContain("DRAFT");
    expect(await labelsOf("other")).toContain("DRAFT");
    await invoke("gmail:loadDraftVersion", {
      accountId: account.id,
      draftId: saved.draftId,
      messageId: saved.messageId,
    });
    expect(await labelsOf("other")).toContain("DRAFT");
    messages.get(saved.messageId)!.version = ++version;
    await expect(
      invoke("gmail:discardThreadDrafts", { accountId: account.id, messageId: saved.messageId }),
    ).rejects.toThrow(/changed/);
    expect(await labelsOf(saved.messageId)).toContain("DRAFT");
    expect(messages.get(saved.messageId)?.folder).toBe("drafts");
    expect(messages.get("other")?.folder).toBe("drafts");
  });

  it("discards only the selected draft to Deleted Items, leaving sibling drafts and received mail alone", async () => {
    deliver("sibling", "drafts", { conversationId: "conv-d", draft: true, fromMe: true });
    deliver("asked", "inbox", { conversationId: "conv-d" });
    deliver("draft", "drafts", { conversationId: "conv-d", draft: true, fromMe: true });
    const { status, labelsOf, invoke } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    await invoke("gmail:discardThreadDrafts", { accountId: account.id, messageId: "draft" });
    expect(messages.get("draft")!.folder).toBe("deleteditems");
    expect(writes.some((w) => w.path.endsWith("/permanentDelete"))).toBe(false);
    expect(await labelsOf("draft")).toBeUndefined();
    expect(messages.get("sibling")!.folder).toBe("drafts");
    expect(await labelsOf("sibling")).toContain("DRAFT");
    expect(messages.get("asked")!.folder).toBe("inbox");
    expect(await labelsOf("asked")).toContain("INBOX");
  });

  it("empties Deleted Items of what Outlook lists there, never mail restored elsewhere", async () => {
    deliver("trashed", "deleteditems");
    deliver("restored", "deleteditems");
    const { status, labelsOf, invoke } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    messages.get("restored")!.folder = "inbox";
    await invoke("gmail:emptyFolder", { accountId: account.id, labelId: "TRASH" });
    // A plain DELETE, as Outlook empties it: recoverable there, never purged.
    expect(writes.filter((w) => w.method === "DELETE").map((w) => w.path)).toEqual([
      "/me/messages/trashed",
    ]);
    expect(writes.some((w) => w.path.endsWith("/permanentDelete"))).toBe(false);
    expect(messages.has("restored")).toBe(true);
    expect(await labelsOf("trashed")).toBeUndefined();
  });

  it("searches with Outlook's engine, Gmail's operators translated", async () => {
    deliver("unread", "inbox");
    deliver("read", "inbox", { isRead: true });
    const { status, provider } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    const page = await Effect.runPromise(
      provider.search!(
        account.id,
        "invoice from:bob has:attachment in:inbox is:unread",
        undefined,
        50,
      ),
    );
    expect(searches).toEqual([
      { path: "/me/mailFolders/inbox/messages", search: '"invoice from:bob hasattachments:true"' },
    ]);
    expect(page.refs.map((r) => r.id)).toEqual(["unread"]);
  });

  it("searches for your own mail with from:me, to:me and cc:me", async () => {
    const { status, provider } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    await Effect.runPromise(provider.search!(account.id, "from:me to:Me -cc:me", undefined, 50));
    expect(searches).toEqual([
      {
        path: "/me/messages",
        search: `"from:${account.id} to:${account.id} NOT cc:${account.id}"`,
      },
    ]);
  });

  describe("sending", () => {
    const compose = { accountId: account.id, to: "you@example.test", subject: "Plans", body: "Hi" };
    const drafts = () => [...messages.values()].filter((m) => m.folder === "drafts");
    const sent = () => [...messages.values()].filter((m) => m.folder === "sentitems");
    async function saved(sessionKey: string) {
      const booted = await boot();
      await until(
        async () => (await booted.status()).fullSyncDone && !(await booted.status()).syncing,
        "the sync",
      );
      const draft = (await booted.invoke("gmail:saveDraft", { ...compose, sessionKey })) as {
        draftId: string;
      };
      writes = [];
      return { ...booted, draftId: draft.draftId };
    }

    it("submits a private copy, then discards the unchanged composer draft", async () => {
      const { invoke, draftId } = await saved("s1");
      const result = await invoke("gmail:sendMessage", { ...compose, sessionKey: "s1" });
      expect(sent()).toHaveLength(1);
      const sentId = sent()[0].id;
      expect(sentId).not.toBe(draftId);
      expect(result).toEqual({ status: "sent", messageId: sentId });
      expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
        "POST /me/messages",
        `POST /me/messages/${sentId}/send`,
        `POST /me/messages/${draftId}/move`,
      ]);
      expect(await drafts()).toEqual([]);
    });

    it("sends the final edits without patching the shared draft", async () => {
      const { invoke, draftId } = await saved("s2");
      await invoke("gmail:sendMessage", { ...compose, body: "Changed", sessionKey: "s2" });
      expect(writes[0].body).toMatchObject({
        body: { content: expect.stringContaining("Changed") },
      });
      expect(writes.some((w) => w.method === "PATCH")).toBe(false);
      expect(sent().map((m) => m.id)).not.toContain(draftId);
      expect(sent()).toHaveLength(1);
      expect(await drafts()).toEqual([]);
    });

    it("counts a send whose answer was lost but went out as sent", async () => {
      const { invoke, draftId } = await saved("s3");
      failures.push({ method: "POST", suffix: "/send", status: 504, apply: true });
      expect(await invoke("gmail:sendMessage", { ...compose, sessionKey: "s3" })).toMatchObject({
        status: "sent",
      });
      expect(sent()).toHaveLength(1);
      expect(sent()[0].id).not.toBe(draftId);
      expect(await drafts()).toEqual([]);
    });

    it("fails a send Outlook never took, keeping the one draft", async () => {
      const { invoke, draftId } = await saved("s4");
      failures.push({ method: "POST", suffix: "/send", status: 504 });
      await expect(invoke("gmail:sendMessage", { ...compose, sessionKey: "s4" })).rejects.toThrow(
        "504",
      );
      expect((await drafts()).map((m) => m.id)).toEqual([draftId]);
      expect(sent()).toEqual([]);
    });

    it("keeps an uncertain send for review, and deletes nothing", async () => {
      const { invoke, draftId } = await saved("s5");
      const copy = `new${created + 1}`;
      failures.push({ method: "POST", suffix: "/send", status: 504 });
      failures.push({ method: "GET", suffix: `/${copy}`, status: 500 });
      expect(await invoke("gmail:sendMessage", { ...compose, sessionKey: "s5" })).toMatchObject({
        status: "uncertain",
      });
      expect((await drafts()).map((m) => m.id)).toEqual([draftId, copy]);
      expect(writes.some((w) => w.method === "DELETE" || w.path.endsWith("/permanentDelete"))).toBe(
        false,
      );
      expect(await invoke("gmail:listSchedules", {})).toMatchObject([
        { state: "failed", error: "May have been sent. Check Sent before sending again." },
      ]);
    });

    it("never repeats a send Outlook answered 503, and counts it sent when it went", async () => {
      const { invoke, draftId } = await saved("s6");
      failures.push({ method: "POST", suffix: "/send", status: 503, apply: true });
      expect(await invoke("gmail:sendMessage", { ...compose, sessionKey: "s6" })).toMatchObject({
        status: "sent",
      });
      expect(writes.filter((w) => w.path.endsWith("/send"))).toHaveLength(1);
      expect(sent()).toHaveLength(1);
      expect(sent()[0].id).not.toBe(draftId);
    });

    it("keeps a scheduled send that may have gone for review, beside its draft", async () => {
      const { invoke, draftId } = await saved("s7");
      const copy = `new${created + 1}`;
      failures.push({ method: "POST", suffix: "/send", status: 504 });
      failures.push({ method: "GET", suffix: `/${copy}`, status: 500 });
      expect(
        await invoke("gmail:sendMessage", {
          ...compose,
          sessionKey: "s7",
          scheduledAt: Date.now() + 3_600_000,
        }),
      ).toMatchObject({ status: "uncertain" });
      expect(writes.some((w) => w.path.endsWith("/permanentDelete"))).toBe(false);
      expect(messages.has(draftId)).toBe(true);
      expect(messages.get(copy)?.folder).toBe("outbox");
      expect(await invoke("gmail:listSchedules", {})).toMatchObject([
        { state: "failed", error: "May have been sent. Check Sent before sending again." },
      ]);
    });

    it("leaves no half-made reply draft when filling it in fails", async () => {
      deliver("original", "inbox");
      const { provider, status } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the sync",
      );
      failures.push({ method: "PATCH", suffix: "/new1", status: 400 });
      await expect(
        Effect.runPromise(
          provider.send(account.id, {
            to: "you@example.test",
            subject: "RE",
            body: "Hi",
            threadId: "conv-original",
          }),
        ),
      ).rejects.toThrow();
      expect(writes.map((w) => `${w.method} ${w.path}`)).toContain(
        "POST /me/messages/new1/permanentDelete",
      );
      expect(await drafts()).toEqual([]);
    });
  });
});
