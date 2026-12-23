import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  drainWrites,
  setTestHost,
  writesUnderway,
  testHttpClient,
  setTestHttpClient,
} from "@otter/core/testing";
import { utf8Encode } from "@otter/core/extension-kit";

import * as drive from "./drive.ts";
import { readKeptArtifacts } from "./answers.ts";
import * as local from "./local.ts";
import { download } from "./transport.ts";

const run = Effect.runPromise;
const withClock = <A, E>(effect: Effect.Effect<A, E>) =>
  run(Effect.provide(effect, TestClock.layer()));

// Drive is the Otter account's: its session comes from the relay for the account signed in.
let user: string | null = null;
let nextUser = 0;
let nextToken = 0;
let exchanged: string[] = [];
/** Holds the relay's answer back while set. */
let relayAnswers: Promise<void> | null = null;
vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  getOtterUser: () => (user ? { id: user } : null),
  relayRequest: (method: string, route: string) =>
    Effect.gen(function* () {
      if (relayAnswers) yield* Effect.promise(() => relayAnswers!);
      const token = `token-${++nextToken}`;
      exchanged.push(`${method} ${route}`);
      tokens.add(token);
      return { token, expiresAt: (yield* Clock.currentTimeMillis) + 3_600_000 };
    }),
}));
/** The Drive sessions Drive still takes. */
const tokens = new Set<string>();

const files = new Map<string, Uint8Array>();
let writesHeld: Promise<void> | undefined;
const broadcasts: string[] = [];
const secrets = new Map<string, string>();
let active = true;
const presence = new Set<(active: boolean) => void>();
function setActive(value: boolean) {
  active = value;
  for (const listener of presence) listener(active);
}

setTestHost({
  onPresence(listener: (active: boolean) => void) {
    presence.add(listener);
    listener(active);
    return () => presence.delete(listener);
  },
  files: {
    read: async (path: string) => files.get(path) ?? null,
    write: async (path: string, data: Uint8Array | string) => {
      if (writesHeld) await writesHeld;
      files.set(path, typeof data === "string" ? utf8Encode(data) : data);
    },
    remove: async (path: string) => void files.delete(path),
    list: async (dir: string) =>
      [...files].flatMap(([path, bytes]) =>
        path.startsWith(`${dir}/`)
          ? [{ name: path.slice(dir.length + 1), size: bytes.length, modifiedAt: 0 }]
          : [],
      ),
    uri: (path: string) => `file:///app/${path}`,
  },
  secrets: {
    get: async (name: string) => secrets.get(name) ?? null,
    set: async (name: string, value: string) => void secrets.set(name, value),
    delete: async (name: string) => void secrets.delete(name),
  },
  broadcast: (channel: string) => void broadcasts.push(channel),
  kind: "mobile",
} as never);

const folder = {
  id: "f1",
  name: "Mine",
  slug: "mine",
  parentId: null,
  kind: "personal",
  role: "owner",
  shared: false,
};
const notes = {
  id: "a1",
  folderId: "f1",
  slug: "notes",
  title: "Notes",
  description: "",
  updatedAt: "2026-11-01T00:00:00Z",
  archivedAt: null,
  url: "https://drive.otterware.app/a1",
  versionCount: 1,
  currentVersion: {
    number: 3,
    label: "",
    entryPath: "notes.md",
    createdAt: "2026-11-01T00:00:00Z",
    createdBy: null,
    fileCount: 1,
    byteSize: 7,
  },
};

const listed = (
  id: string,
  entryPath: string,
  preview?: { url: string; expiresAt: string; contentType: string },
) => ({
  ...notes,
  id,
  slug: id,
  currentVersion: { ...notes.currentVersion, entryPath },
  ...(preview ? { preview } : {}),
});
const LINK = "https://usercontent.otterware.app/raw/session/grant";
const THUMBNAIL = "https://usercontent.otterware.app/raw/thumbnail/";
const report = listed("a2", "report.pdf");
const page = listed("a3", "index.html", {
  url: LINK,
  expiresAt: new Date(5 * 60_000).toISOString(),
  contentType: "text/html",
});
const clip = listed("a4", "clip.mp4");
const fakePdf = listed("a5", "fake.pdf");
const bigWorkbook = {
  ...notes,
  id: "a6",
  currentVersion: { ...notes.currentVersion, entryPath: "big.xlsx", byteSize: 30_000_000 },
};
const table = listed("a7", "table.md");
/** Holds a kept file's download back while set. */
let contentAnswers: Promise<void> | null = null;
let contentHeld = () => {};
/** Holds the next download back; `held` settles once it is waiting. */
function holdContent() {
  let answer = () => {};
  contentAnswers = new Promise((resolve) => (answer = resolve));
  const held = new Promise<void>((resolve) => (contentHeld = resolve));
  return { answer, held };
}
/** A lookup that Drive answers only once the folders are asked for too. */
let foldersAsked = () => {};
let foldersWanted = Promise.resolve();

let listing: unknown[] = [];
let asked: string[] = [];

function useClient(respond: (url: string, init: RequestInit) => Promise<Response>) {
  setTestHttpClient(testHttpClient((url, init) => respond(String(url), init ?? {})));
}

async function driveResponse(url: string, init?: RequestInit) {
  const path = new URL(url).pathname;
  asked.push(path);
  const bearer = new Headers(init?.headers).get("authorization")?.slice(7) ?? "";
  if (!tokens.has(bearer)) return Response.json({ error: { message: "no" } }, { status: 401 });
  if (path === "/api/v1/folders") {
    foldersAsked();
    return Response.json({ data: [folder] });
  }
  if (path === "/api/v1/artifacts")
    return Response.json({
      data: listing,
      pagination: { nextCursor: null },
    });
  if (path === "/api/v1/artifacts/a1") {
    await foldersWanted;
    return Response.json({ data: notes });
  }
  const one = listing.find((a) => path === `/api/v1/artifacts/${(a as { id: string }).id}`);
  if (one) return Response.json({ data: one });
  if (path === "/api/v1/artifacts/a2/content") {
    contentHeld();
    await contentAnswers;
    return new Response("%PDF-1.4", { headers: { "content-type": "application/pdf" } });
  }
  if (path === "/api/v1/artifacts/a5/content")
    return new Response("<script>", { headers: { "content-type": "application/pdf" } });
  if (path === "/api/v1/artifacts/a5/preview")
    return Response.json({
      data: { url: LINK, contentType: "application/pdf", version: fakePdf.currentVersion },
    });
  if (path === "/api/v1/artifacts/a3/preview")
    return Response.json({
      data: { url: `${LINK}-asked`, contentType: "text/html", version: page.currentVersion },
    });
  if (path === "/api/v1/artifacts/a6/preview")
    return Response.json({
      data: { url: LINK, contentType: "", version: bigWorkbook.currentVersion },
    });
  if (path === "/api/v1/artifacts/a7/preview")
    return Response.json({
      data: {
        url: LINK,
        contentType: "text/tab-separated-values",
        version: { ...table.currentVersion, number: 2, entryPath: "export" },
      },
    });
  if (path === "/api/v1/artifacts/a7/content") return new Response("a\tb");
  if (path === "/api/v1/artifacts/a1/content") {
    contentHeld();
    await contentAnswers;
    return new Response("# Hello", { headers: { "content-type": "text/markdown" } });
  }
  return new Response(null, { status: 404 });
}

beforeEach(() => {
  active = true;
  files.clear();
  secrets.clear();
  // An account each: what's kept in memory is by account.
  user = `user-${++nextUser}`;
  exchanged = [];
  asked = [];
  listing = [notes];
  useClient(driveResponse);
});
afterEach(async () => {
  await run(drainWrites);
  setTestHttpClient();
});

describe("what this device keeps", () => {
  it("opens a listed document with one request, and again with none", async () => {
    await run(drive.artifacts("f1"));
    asked = [];
    const shown = { kind: "markdown", text: "# Hello", truncated: false };
    expect(await run(drive.preview("a1", "f1"))).toEqual(shown);
    expect(asked).toEqual(["/api/v1/artifacts/a1/content"]);
    await run(drainWrites);
    asked = [];
    expect(await run(drive.preview("a1", "f1"))).toEqual(shown);
    expect(asked).toEqual([]);
  });

  it("shares the folder lookup across a burst of readers and retries a failed request", async () => {
    let refused = true;
    useClient(async (input: string, init?: RequestInit) => {
      if (refused) {
        refused = false;
        return new Response(null, { status: 503 });
      }
      return driveResponse(input, init);
    });
    await expect(run(drive.folders())).rejects.toThrow("503");
    await Promise.all([
      run(drive.folders()),
      run(drive.folders()),
      run(drive.getArtifact("a1", "f1")),
    ]);
    expect(asked.filter((path) => path === "/api/v1/folders")).toHaveLength(1);
  });

  it("keeps thumbnail grants off disk and ignores old grants when reading a saved list", async () => {
    const thumbnailUrl = THUMBNAIL + "fresh";
    listing = [{ ...notes, thumbnailUrl }];
    const live = await run(drive.artifacts("f1"));
    expect(live[0]?.thumbnailUrl).toBe(thumbnailUrl);
    await run(drainWrites);
    const key = "artifacts\nf1";
    expect((await run(local.savedList(readKeptArtifacts, user!, key)))?.data).toMatchObject([
      { thumbnailUrl: null },
    ]);
    await run(local.saveList(user!, key, [{ ...live[0], thumbnailUrl: THUMBNAIL + "old" }]));
    await run(drainWrites);
    expect((await run(drive.saved("artifacts", "f1")))?.data).toMatchObject([
      { thumbnailUrl: null },
    ]);
    const raw = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response("abc", { headers: { "content-type": "image/jpeg" } }),
    );
    useClient(raw);
    expect(await run(drive.thumbnail("a1", "f1"))).toBe("data:image/jpeg;base64,YWJj");
    expect(raw).toHaveBeenCalledExactlyOnceWith(
      thumbnailUrl,
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(new Headers(raw.mock.calls[0]![1].headers).has("authorization")).toBe(false);
  });

  it.each([
    [401, "expired_grant"],
    [404, "thumbnail_not_found"],
  ] as const)(
    "drops a missing thumbnail (%i, %s) without renewing the account",
    async (status, code) => {
      listing = [{ ...notes, thumbnailUrl: THUMBNAIL + "gone" }];
      await run(drive.artifacts("f1"));
      const raw = vi.fn(async () => Response.json({ error: { code } }, { status }));
      useClient(raw);
      expect(await run(drive.thumbnail("a1", "f1"))).toBeNull();
      expect(await run(drive.thumbnail("a1", "f1"))).toBeNull();
      expect(raw).toHaveBeenCalledOnce();
      expect(exchanged).toHaveLength(1);
    },
  );

  it("reports invalid thumbnail signatures even though they also return 401", async () => {
    listing = [{ ...notes, thumbnailUrl: THUMBNAIL + "invalid" }];
    await run(drive.artifacts("f1"));
    useClient(async () =>
      Response.json(
        { error: { code: "invalid_grant", message: "Invalid thumbnail grant." } },
        { status: 401 },
      ),
    );
    await expect(run(drive.thumbnail("a1", "f1"))).rejects.toThrow("Invalid thumbnail grant.");
  });

  it("does not discard a newer listing when a previous thumbnail expires in flight", async () => {
    listing = [{ ...notes, thumbnailUrl: THUMBNAIL + "old" }];
    await run(drive.artifacts("f1"));
    useClient(async (input: string, init?: RequestInit) => {
      if (input === THUMBNAIL + "old") {
        listing = [{ ...notes, thumbnailUrl: THUMBNAIL + "new" }];
        await run(drive.artifacts("f1"));
        return Response.json({ error: { code: "expired_grant" } }, { status: 401 });
      }
      if (input === THUMBNAIL + "new")
        return new Response("abc", { headers: { "content-type": "image/jpeg" } });
      return driveResponse(input, init);
    });
    expect(await run(drive.thumbnail("a1", "f1"))).toBeNull();
    expect(await run(drive.thumbnail("a1", "f1"))).toBe("data:image/jpeg;base64,YWJj");
  });

  it("still reports an account refused while checking a thumbnail's document", async () => {
    useClient(async () => new Response(null, { status: 401 }));
    await expect(run(drive.thumbnail("a1", "f1"))).rejects.toThrow(
      "didn't accept your Otter account",
    );
  });

  it("cannot reuse a listing's thumbnail after the account changes", async () => {
    listing = [{ ...notes, thumbnailUrl: THUMBNAIL + "first" }];
    await run(drive.artifacts("f1"));
    user = `user-${++nextUser}`;
    await run(drive.accountChanged);
    expect(await run(drive.thumbnail("a1", "f1"))).toBeNull();
    expect(asked).not.toContain("/raw/thumbnail/first");
  });

  it("rejects a repeated cursor even when both pages are empty", async () => {
    let pages = 0;
    useClient(async (input: string, init?: RequestInit) => {
      if (new URL(input).pathname === "/api/v1/artifacts") {
        if (++pages > 2) throw new Error("repeated page escaped");
        return Response.json({ data: [], pagination: { nextCursor: "again" } });
      }
      return driveResponse(input, init);
    });
    await expect(run(drive.artifacts("f1"))).rejects.toThrow("repeated a page");
    expect(pages).toBe(2);
  });

  it("releases the response reader after the last chunk", async () => {
    const response = Response.json({ data: [folder] });
    useClient(async () => response);
    expect(await run(drive.folders())).toHaveLength(1);
    expect(response.body?.locked).toBe(false);
  });

  it("forwards a cancelled download to the response reader and releases its lock", async () => {
    const cancel = vi.fn();
    const reading = vi.fn();
    const source = new ReadableStream<Uint8Array>({ pull: reading, cancel }, { highWaterMark: 0 });
    useClient(async () => new Response(source));
    const controller = new AbortController();
    const pending = run(download("/api/v1/artifacts/a1/download", "application/zip"), {
      signal: controller.signal,
    });
    const stopped = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(reading).toHaveBeenCalled());
    controller.abort();
    await stopped;
    expect(cancel).toHaveBeenCalledOnce();
    expect(source.locked).toBe(false);
  });

  it("cancels the response body and drops the result if sign-out follows the headers", async () => {
    const cancel = vi.fn();
    const reading = vi.fn();
    const source = new ReadableStream<Uint8Array>({ pull: reading, cancel });
    useClient(async () => new Response(source));
    const opening = run(drive.folders());
    const rejected = expect(opening).rejects.toThrow("Sign in to Otter");
    await vi.waitFor(() => expect(reading).toHaveBeenCalled());
    user = null;
    await run(drive.accountChanged);
    await rejected;
    expect(cancel).toHaveBeenCalledOnce();
    expect(source.locked).toBe(false);
  });

  it("aborts a suspended folder read and starts it again on return", () =>
    withClock(
      Effect.gen(function* () {
        const started = yield* Deferred.make<AbortSignal>();
        const fetch = vi.fn(driveResponse).mockImplementationOnce((_url, init) => {
          Deferred.doneUnsafe(started, Effect.succeed(init!.signal!));
          return new Promise<Response>(() => {});
        });
        useClient(fetch);
        const folders = yield* Effect.forkChild(drive.folders());
        const first = yield* Deferred.await(started);
        expect(first.aborted).toBe(false);
        setActive(false);
        yield* TestClock.adjust("3 hours");
        expect(first.aborted).toBe(true);
        expect(fetch).toHaveBeenCalledOnce();
        setActive(true);
        expect(yield* Fiber.join(folders)).toEqual([folder]);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(presence.size).toBe(0);
      }),
    ));

  it("waits to list documents when the phone left just after loading folders", () =>
    withClock(
      Effect.gen(function* () {
        yield* drive.folders();
        setActive(false);
        const documents = yield* Effect.forkChild(drive.artifacts("f1"));
        yield* TestClock.adjust("2 minutes");
        expect(asked).toEqual(["/api/v1/folders"]);
        setActive(true);
        expect(yield* Fiber.join(documents)).toMatchObject([{ id: "a1" }]);
        expect(asked).toEqual(["/api/v1/folders", "/api/v1/artifacts"]);
        expect(presence.size).toBe(0);
      }),
    ));

  it("still times out a silent foreground listing and allows the next read", () =>
    withClock(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const fetch = vi.fn(driveResponse).mockImplementationOnce(() => {
          Deferred.doneUnsafe(started, Effect.void);
          return new Promise<Response>(() => {});
        });
        useClient(fetch);
        const folders = yield* Effect.forkChild(drive.folders());
        yield* Deferred.await(started);
        yield* TestClock.adjust("1 minute");
        expect(yield* Effect.flip(Fiber.join(folders))).toMatchObject({ _tag: "ProviderTimedOut" });
        expect(fetch).toHaveBeenCalledOnce();
        expect(yield* drive.folders()).toEqual([folder]);
        expect(presence.size).toBe(0);
      }),
    ));

  it("releases a paused listing on sign-out without fetching for the next account", async () => {
    setActive(false);
    const folders = run(drive.folders());
    const rejected = expect(folders).rejects.toThrow("Sign in to Otter");
    await vi.waitFor(() => expect(presence.size).toBe(1));
    user = null;
    await run(drive.accountChanged);
    await rejected;
    expect(presence.size).toBe(0);
    setActive(true);
    expect(asked).toEqual([]);
  });

  it("cancels an unresponsive download after a minute of silence", () =>
    withClock(
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const cancel = vi.fn();
        const source = new ReadableStream<Uint8Array>(
          {
            pull() {
              Deferred.doneUnsafe(reading, Effect.void);
            },
            cancel,
          },
          { highWaterMark: 0 },
        );
        useClient(async () => new Response(source));
        const waiting = yield* Effect.forkChild(drive.folders());
        yield* Deferred.await(reading);
        yield* TestClock.adjust("1 minute");
        expect(yield* Effect.flip(Fiber.join(waiting))).toMatchObject({ _tag: "ProviderTimedOut" });
        expect(cancel).toHaveBeenCalledOnce();
        expect(source.locked).toBe(false);
      }),
    ));

  it("lets a download continue for more than a minute while bytes keep arriving", () =>
    withClock(
      Effect.gen(function* () {
        const reading = yield* Deferred.make<ReadableStreamDefaultController<Uint8Array>>();
        const source = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              Deferred.doneUnsafe(reading, Effect.succeed(controller));
            },
          },
          { highWaterMark: 0 },
        );
        useClient(async () => new Response(source));
        const waiting = yield* Effect.forkChild(
          download("/api/v1/artifacts/a1/download", "application/zip"),
        );
        const controller = yield* Deferred.await(reading);
        yield* TestClock.adjust("45 seconds");
        controller.enqueue(Uint8Array.of(1, 2));
        yield* TestClock.adjust("45 seconds");
        controller.enqueue(Uint8Array.of(3));
        controller.close();
        expect((yield* Fiber.join(waiting)).bytes).toEqual(Uint8Array.of(1, 2, 3));
        expect(source.locked).toBe(false);
      }),
    ));

  it("keeps the lists, and leaves out a drive turned off", async () => {
    await run(drive.artifacts("f1"));
    await run(drainWrites);
    expect((await run(drive.saved("artifacts", "f1")))?.data).toMatchObject([{ id: "a1" }]);
    expect((await run(drive.saved("folders")))?.data).toMatchObject([{ id: "f1" }]);
    await run(drive.setDriveHidden("f1", true));
    expect(await run(drive.saved("artifacts", "f1"))).toBeNull();
    expect((await run(drive.saved("folders")))?.data).toEqual([]);
  });

  it("asks the relay for Drive's session once, and again when Drive turns it away", async () => {
    await Promise.all([run(drive.artifacts("f1")), run(drive.folders())]);
    expect(exchanged).toEqual(["POST /v1/drive/session"]);
    tokens.clear();
    expect(await run(drive.artifacts("f1"))).toMatchObject([{ id: "a1" }]);
    expect(exchanged).toHaveLength(2);
  });

  it("keeps no Drive session for an account signed out of while it was asked for", async () => {
    let answer = () => {};
    relayAnswers = new Promise((resolve) => (answer = resolve));
    const asking = run(drive.folders());
    user = `user-${++nextUser}`;
    answer();
    relayAnswers = null;
    await expect(asking).rejects.toThrow("Sign in to Otter");
    expect(secrets.has("otter-drive")).toBe(false);
  });

  it("shows the lists kept before the relay or Drive answers", async () => {
    let release!: () => void;
    writesHeld = new Promise((resolve) => (release = resolve));
    try {
      expect(await run(drive.artifacts("f1"))).toMatchObject([{ id: "a1" }]);
      expect(files.size).toBe(0);
      expect(writesUnderway()).toBe(true);
    } finally {
      release();
      writesHeld = undefined;
    }
    await run(drainWrites);
    expect(writesUnderway()).toBe(false);
    secrets.delete("otter-drive");
    exchanged = [];
    asked = [];
    expect((await run(drive.saved("artifacts", "f1")))?.data).toMatchObject([{ id: "a1" }]);
    expect([...exchanged, ...asked]).toEqual([]);
  });

  it("forgets it all on signing out of Otter", async () => {
    await run(drive.artifacts("f1"));
    await run(drive.preview("a1", "f1"));
    await run(drainWrites);
    user = null;
    await run(drive.accountChanged);
    expect(files.size).toBe(0);
    expect(secrets.has("otter-drive")).toBe(false);
    expect(await run(drive.driveStatus())).toMatchObject({ connected: false });
  });
});

describe("opening a document in place", () => {
  beforeEach(() => {
    listing = [notes, report, page, clip, fakePdf, bigWorkbook, table];
  });

  it("keeps a PDF whole, and opens it again with nothing asked of Drive or the relay", async () => {
    await run(drive.artifacts("f1"));
    asked = [];
    const shown = await run(drive.preview("a2", "f1", 3));
    expect(shown).toMatchObject({ kind: "frame" });
    expect("url" in shown && shown.url).toMatch(/^file:\/\/\/app\/otter-drive\/files\/\w+\.pdf$/);
    expect(asked).toEqual(["/api/v1/artifacts/a2/content"]);
    secrets.delete("otter-drive");
    exchanged = [];
    asked = [];
    expect(await run(drive.preview("a2", "f1", 3))).toEqual(shown);
    expect([...exchanged, ...asked]).toEqual([]);
  });

  it("opens a listed page by the link the list came with, while it has a minute left", () =>
    withClock(
      Effect.gen(function* () {
        yield* drive.artifacts("f1");
        asked = [];
        expect(yield* drive.preview("a3", "f1", 3)).toEqual({
          kind: "frame",
          url: LINK,
          expiresAt: page.preview!.expiresAt,
        });
        expect(asked).toEqual([]);
        yield* TestClock.adjust("270 seconds");
        yield* drive.artifacts("f1");
        asked = [];
        expect(yield* drive.preview("a3", "f1", 3)).toMatchObject({
          kind: "frame",
          url: `${LINK}-asked`,
        });
        expect(asked).toEqual(["/api/v1/artifacts/a3/preview"]);
      }),
    ));

  it("hands the iPhone's player the video's file and the session to stream it with", async () => {
    await run(drive.artifacts("f1"));
    const source = await run(drive.stream("a4", "f1"));
    expect(source.url).toBe("https://drive.otterware.app/api/v1/artifacts/a4/content?version=3");
    expect(source.headers["x-otterdrive-folder"]).toBe("f1");
    expect(tokens.has(source.headers.authorization!.slice(7))).toBe(true);
  });

  it("looks a document up and lists the folders at once", async () => {
    foldersWanted = new Promise((resolve) => (foldersAsked = resolve));
    try {
      expect(await run(drive.getArtifact("a1", "f1"))).toMatchObject({ id: "a1" });
    } finally {
      foldersWanted = Promise.resolve();
      foldersAsked = () => {};
    }
  });

  it("shows nothing kept from a drive turned off, or for another account", async () => {
    await run(drive.artifacts("f1"));
    await run(drive.preview("a2", "f1", 3));
    await run(drive.setDriveHidden("f1", true));
    await expect(run(drive.preview("a2", "f1", 3))).rejects.toThrow("turned off");
    await run(drive.setDriveHidden("f1", false));
    user = `user-${++nextUser}`;
    await run(drive.artifacts("f1"));
    asked = [];
    await run(drive.preview("a2", "f1", 3));
    expect(asked).toEqual(["/api/v1/artifacts/a2/content"]);
  });

  it("keeps nothing a download finished after signing out", async () => {
    await run(drive.artifacts("f1"));
    const { answer, held } = holdContent();
    const opening = run(drive.preview("a2", "f1", 3));
    await held;
    user = null;
    answer();
    contentAnswers = null;
    await expect(opening).rejects.toThrow("Sign in to Otter");
    expect([...files.keys()].filter((path) => path.startsWith("otter-drive/files/"))).toEqual([]);
  });

  it("leaves a PDF that isn't one on Drive's host", async () => {
    await run(drive.artifacts("f1"));
    asked = [];
    expect(await run(drive.preview("a5", "f1", 3))).toMatchObject({ kind: "frame", url: LINK });
    expect(asked).toEqual(["/api/v1/artifacts/a5/content", "/api/v1/artifacts/a5/preview"]);
    expect([...files.keys()].filter((path) => path.startsWith("otter-drive/files/"))).toEqual([]);
  });

  it("leaves a workbook too big to read on Drive's host", async () => {
    await run(drive.artifacts("f1"));
    asked = [];
    expect(await run(drive.preview("a6", "f1"))).toEqual({ kind: "frame", url: LINK });
    expect(asked).toEqual(["/api/v1/artifacts/a6/preview"]);
  });

  it("asks Drive what an earlier version is before it reads it, and keeps it under its own number", async () => {
    await run(drive.artifacts("f1"));
    asked = [];
    const shown = { kind: "table", delimiter: "\t", text: "a\tb", truncated: false };
    expect(await run(drive.preview("a7", "f1", 2))).toEqual(shown);
    expect(asked).toEqual(["/api/v1/artifacts/a7/preview", "/api/v1/artifacts/a7/content"]);
    asked = [];
    expect(await run(drive.preview("a7", "f1", 2))).toEqual(shown);
    expect(asked).toEqual([]);
  });

  it("asks Drive for a kept copy whose folder this device no longer has", async () => {
    await run(drive.artifacts("f1"));
    await run(drive.preview("a2", "f1", 3));
    await run(local.saveList(user!, "folders", []));
    await run(drainWrites);
    secrets.delete("otter-drive");
    exchanged = [];
    expect(await run(drive.preview("a2", "f1", 3))).toMatchObject({ kind: "frame" });
    expect(exchanged).toEqual(["POST /v1/drive/session"]);
  });

  it("keeps no text a download finished after signing out", async () => {
    await run(drive.artifacts("f1"));
    const { answer, held } = holdContent();
    const opening = run(drive.preview("a1", "f1", 3));
    await held;
    user = null;
    answer();
    contentAnswers = null;
    await expect(opening).rejects.toThrow("Sign in to Otter");
    await run(drainWrites);
    expect([...files.keys()].filter((path) => path.startsWith("otter-drive/documents/"))).toEqual(
      [],
    );
  });

  it("looks a document up again after a minute, and still opens it by its list's link", () =>
    withClock(
      Effect.gen(function* () {
        yield* drive.artifacts("f1");
        yield* TestClock.adjust("2 minutes");
        asked = [];
        expect(yield* drive.preview("a3", "f1", 3)).toMatchObject({ kind: "frame", url: LINK });
        expect(asked).toEqual(["/api/v1/artifacts/a3", "/api/v1/folders"]);
      }),
    ));

  it("keeps nothing a download finished after signing out and back in", async () => {
    await run(drive.artifacts("f1"));
    const { answer, held } = holdContent();
    const rejected = expect(run(drive.preview("a2", "f1", 3))).rejects.toThrow("Sign in to Otter");
    await held;
    const signedIn = user;
    user = null;
    await run(drive.accountChanged);
    user = signedIn;
    answer();
    contentAnswers = null;
    await rejected;
    expect([...files.keys()].filter((path) => path.startsWith("otter-drive/files/"))).toEqual([]);
  });

  it("leaves the copy a later download kept when an earlier one finishes", async () => {
    await run(drive.artifacts("f1"));
    const { answer, held } = holdContent();
    const earlier = expect(run(drive.preview("a2", "f1", 3))).rejects.toThrow("Sign in to Otter");
    await held;
    const signedIn = user;
    user = null;
    await run(drive.accountChanged);
    user = signedIn;
    contentAnswers = null;
    const later = await run(drive.preview("a2", "f1", 3));
    answer();
    await earlier;
    expect([...files.keys()].filter((path) => path.startsWith("otter-drive/files/"))).toHaveLength(
      1,
    );
    expect(await run(drive.preview("a2", "f1", 3))).toEqual(later);
  });
});

describe("keeping up with Drive", () => {
  it("keeps a folder's newest small documents ahead, but not its pages or videos", async () => {
    listing = [notes, report, page, clip];
    await run(drive.artifacts("f1"));
    // At once, as the iPhone asks when the list comes in: before its copy on disk is written.
    await run(drive.prefetch("f1"));
    const kept = [...files.keys()].filter(
      (path) => path.startsWith("otter-drive/files/") || path.startsWith("otter-drive/documents/"),
    );
    expect(kept.filter((path) => path.endsWith(".pdf"))).toHaveLength(1);
    expect(kept.filter((path) => path.endsWith(".json"))).toHaveLength(1);
    expect(asked).not.toContain("/api/v1/artifacts/a3/preview");
    expect(asked).not.toContain("/api/v1/artifacts/a4/content");
    asked = [];
    expect(await run(drive.preview("a1", "f1", 3))).toMatchObject({ kind: "markdown" });
    expect(await run(drive.preview("a2", "f1", 3))).toMatchObject({ kind: "frame" });
    expect(asked).toEqual([]);
  });

  it("tells the screens when Drive changed elsewhere, and looks documents up again", async () => {
    await run(drive.artifacts("f1"));
    broadcasts.length = 0;
    drive.changedElsewhere();
    expect(broadcasts).toEqual(["otterDrive:changed"]);
    asked = [];
    await run(drive.getArtifact("a1", "f1"));
    expect(asked).toContain("/api/v1/artifacts/a1");
  });
});

describe("reading what Drive answers", () => {
  const answering = (path: string, answer: () => Response) => {
    useClient(async (input: string, init?: RequestInit) =>
      new URL(input).pathname === path ? answer() : driveResponse(input, init),
    );
  };

  it("takes fields it doesn't know, and leaves them out", async () => {
    answering("/api/v1/folders", () => Response.json({ data: [{ ...folder, color: "red" }] }));
    expect(await run(drive.folders())).toEqual([folder]);
  });

  it("refuses an answer missing what it needs, keeps nothing of it, and asks again", async () => {
    let answer: unknown = { data: [{ id: "f1" }] };
    answering("/api/v1/folders", () => Response.json(answer));
    await expect(run(drive.folders())).rejects.toThrow("doesn't understand");
    await run(drainWrites);
    expect(files.size).toBe(0);
    answer = { data: [folder] };
    expect(await run(drive.folders())).toEqual([folder]);
  });

  it("ignores a kept list it can't read", async () => {
    await run(local.saveList(user!, "folders", [{ id: "f1" }]));
    await run(drainWrites);
    expect(files.size).toBe(1);
    expect(await run(drive.saved("folders"))).toBeNull();
  });

  it("gives the bucket just connected, whose name Settings shows", async () => {
    const backend = {
      id: "b1",
      name: "Archive",
      location: { provider: "gcs", bucket: "archive", prefix: "" },
      isDefault: true,
      fileCount: 0,
      byteSize: 0,
      createdAt: "2026-11-01T00:00:00Z",
      verifiedAt: null,
    };
    answering("/api/v1/folders/f1/storage", () => Response.json({ data: backend }));
    const change = { action: "connect", input: { provider: "gcs" } } as const;
    expect(await run(drive.changeStorage("f1", change))).toEqual(backend);
  });

  it("stops the download when the caller gives up", async () => {
    await run(drive.artifacts("f1"));
    const cancel = vi.fn();
    const reading = vi.fn();
    answering(
      "/api/v1/artifacts/a1/content",
      () => new Response(new ReadableStream<Uint8Array>({ pull: reading, cancel })),
    );
    const caller = new AbortController();
    const opening = run(drive.preview("a1", "f1"), { signal: caller.signal });
    const stopped = expect(opening).rejects.toThrow();
    await vi.waitFor(() => expect(reading).toHaveBeenCalled());
    caller.abort();
    await stopped;
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  });
});
