import * as Effect from "effect/Effect";
import { attempt, getOtterUser, platform, utf8Decode } from "@otter/core/extension-kit";
import { DEFAULT_API_URL } from "@otter/contracts/drive";
import type { DrivePreview } from "../shared/operations.ts";
import * as answers from "./answers.ts";
import * as local from "./local.ts";
import { documentAccess } from "./access.ts";

import { ask, download } from "./transport.ts";
import { API, readHidden, type Session } from "./account.ts";
import { ref } from "./documents.ts";
import { refusal } from "./folders.ts";

const MAX_TEXT = 2_000_000;

const MAX_WORKBOOK = 25_000_000;

const MAX_ROWS = 5_000;

const KINDS: { kind: DrivePreview["kind"]; extensions: string[]; type: RegExp }[] = [
  { kind: "table", extensions: ["tsv", "csv"], type: /^text\/(tab-separated-values|csv)$/ },
  {
    kind: "workbook",
    extensions: ["xlsx"],
    type: /^application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet$/,
  },
  { kind: "markdown", extensions: ["md", "markdown"], type: /^text\/markdown$/ },
  { kind: "text", extensions: ["txt", "json"], type: /^text\/plain$/ },
  { kind: "video", extensions: ["mp4", "m4v", "webm", "mov", "ogv"], type: /^video\// },
  {
    kind: "image",
    extensions: ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "avif", "bmp", "tif", "tiff"],
    type: /^image\//,
  },
];

const mediaType = (contentType: string) => contentType.split(";")[0]?.trim().toLowerCase() ?? "";
const extensionOf = (entryPath: string) => entryPath.split(".").pop()?.toLowerCase() ?? "";

export function documentKind(contentType: string, entryPath: string): DrivePreview["kind"] {
  const type = mediaType(contentType);
  const extension = extensionOf(entryPath);
  const match = KINDS.find((one) => one.extensions.includes(extension) || one.type.test(type));
  return match?.kind ?? "frame";
}

type OpenDocument = { auth: Session; folder: string | undefined; id: string };
type VersionFile = Pick<answers.ArtifactVersion, "number" | "entryPath" | "byteSize">;

export const preview = Effect.fnUntraced(function* (
  id: string,
  folderId?: string,
  versionNumber?: number,
) {
  const shownBefore = yield* keptWithoutAsking(id, folderId, versionNumber);
  if (shownBefore) return shownBefore;
  const { auth, folder, raw } = yield* documentAccess(id, folderId);
  const document = { auth, folder, id };
  const current = raw.currentVersion;
  const number = versionNumber ?? current?.number;
  const keptBefore = number ? yield* kept(keptVersion(document, number)) : null;
  if (keptBefore) return keptBefore;

  const known = current && current.number === number ? current : null;
  return yield* openFromDrive(document, known, versionNumber);
});

const openFromDrive = Effect.fnUntraced(function* (
  document: OpenDocument,
  known: VersionFile | null,
  versionNumber: number | undefined,
) {
  if (known && readsContent(known)) return yield* draw(document, known, "");
  const keepsKnown = known !== null && keepsVersion(known, "");
  const keptKnown = keepsKnown ? yield* keep(document, known) : null;
  if (keptKnown) return keptKnown;

  const page = yield* drivePage(document, known, versionNumber);
  const keptPage =
    !keepsKnown && keepsVersion(page.version, page.contentType)
      ? yield* keep(document, page.version)
      : null;
  return keptPage ?? drawnByDrive(page) ?? (yield* draw(document, page.version, page.contentType));
});

const keptWithoutAsking = Effect.fnUntraced(function* (
  id: string,
  folder?: string,
  version?: number,
) {
  const user = getOtterUser()?.id;
  if (!version || !user || (yield* refusedHere(user, folder))) return null;
  return yield* kept({ user, folder, id, version });
});

const keptVersion = ({ auth, folder, id }: OpenDocument, version: number): local.Kept => ({
  user: auth.user,
  folder,
  id,
  version,
});

const DRAWN_FROM_URL = new Set<DrivePreview["kind"]>(["video", "image", "frame"]);

function readsContent({ entryPath, byteSize }: VersionFile) {
  return !DRAWN_FROM_URL.has(documentKind("", entryPath)) && byteSize <= MAX_WORKBOOK;
}

const keepsVersion = ({ entryPath, byteSize }: VersionFile, contentType: string) =>
  keeps(documentKind(contentType, entryPath), entryPath, contentType, byteSize);

function drawnByDrive({ url, expiresAt, contentType, version }: answers.Page): DrivePreview | null {
  const kind = documentKind(contentType, version.entryPath);
  const until = expiresAt ? { expiresAt } : {};
  if (kind === "video" || kind === "image" || kind === "frame") return { kind, url, ...until };
  if (kind === "workbook" && version.byteSize > MAX_WORKBOOK)
    return { kind: "frame", url, ...until };
  return null;
}

function drivePage(
  document: OpenDocument,
  known: VersionFile | null,
  versionNumber: number | undefined,
) {
  const listed = known && listedPage(document, known);
  return listed ? Effect.succeed(listed) : askForPage(document, versionNumber);
}

function listedPage({ auth, id }: OpenDocument, version: VersionFile): answers.Page | null {
  const link = auth.cache.links.get(id);
  if (link?.version !== version.number) return null;
  const lastsAMinute = Date.parse(link.expiresAt) > Date.now() + 60_000;
  return lastsAMinute ? { ...link, version } : null;
}

const askForPage = ({ auth, folder, id }: OpenDocument, version?: number) =>
  Effect.map(
    ask(
      answers.readPage,
      `${API}/artifacts/${ref(id)}/preview${version ? `?version=${version}` : ""}`,
      { auth, folder },
    ),
    ({ data }) => data,
  );

const contentOf = ({ auth, folder, id }: OpenDocument, { number, entryPath }: VersionFile) =>
  download(
    `${API}/artifacts/${ref(id)}/content?${new URLSearchParams({ path: entryPath, version: String(number) })}`,
    "*/*",
    { auth, folder },
  );

const draw = Effect.fnUntraced(function* (
  document: OpenDocument,
  version: VersionFile,
  listedType: string,
) {
  const since = local.keeping();
  const { type, bytes } = yield* contentOf(document, version);
  const shown = yield* attempt(() => drawContent(bytes, listedType || type, version.entryPath));
  yield* local.saveDocument(keptVersion(document, version.number), shown, since);
  return shown;
});

async function drawContent(
  bytes: Uint8Array,
  contentType: string,
  entryPath: string,
): Promise<DrivePreview> {
  const kind = documentKind(contentType, entryPath);
  if (kind === "workbook") return workbook(bytes);
  const text = new TextDecoder().decode(bytes.subarray(0, MAX_TEXT));
  const truncated = bytes.length > MAX_TEXT;
  if (kind === "table") {
    const tsv = /\.tsv$/i.test(entryPath) || contentType.includes("tab-separated");
    return { kind, delimiter: tsv ? "\t" : ",", text, truncated };
  }
  return { kind: kind === "markdown" ? kind : "text", text, truncated };
}

/**
 * Whether the folder's drive (Shared with me, with none) is off, by what this device last saw:
 * a folder it hasn't seen is left to Drive.
 */
const refusedHere = Effect.fnUntraced(function* (user: string, folderId: string | undefined) {
  const list = (yield* local.savedList(answers.readKeptFolders, user, "folders"))?.data ?? [];
  if (folderId && !list.some((f) => f.id === folderId)) return true;
  return refusal(list, { hidden: yield* readHidden }, folderId) !== null;
});

const MAX_KEPT = 50 * 1024 * 1024;

const isPdf = (entryPath: string, contentType: string) =>
  /\.pdf$/i.test(entryPath) || mediaType(contentType) === "application/pdf";

/**
 * Whether this app keeps the file to draw it from where it is: where its views can load a file
 * (the iPhone), an image or a PDF. A page stays on Drive's host, where its own files are and its
 * scripts run walled off; a video streams (`stream`).
 */
export const keeps = (
  kind: DrivePreview["kind"],
  entryPath: string,
  contentType: string,
  byteSize: number,
) =>
  platform().files.uri !== undefined &&
  byteSize <= MAX_KEPT &&
  (kind === "image" || (kind === "frame" && isPdf(entryPath, contentType)));

export const kept = Effect.fnUntraced(function* (version: local.Kept) {
  const shown = yield* local.savedDocument(version);
  if (shown) return shown;
  const uri = platform().files.uri;
  const file = uri ? yield* local.keptFile(version) : null;
  return file && uri ? fileAt(uri(file), file.endsWith(".pdf")) : null;
});

const fileAt = (url: string, pdf: boolean): DrivePreview => ({
  kind: pdf ? "frame" : "image",
  url,
});

/**
 * Keeps the version's file and gives where it is, or null when it isn't what it said: a "PDF"
 * that isn't one stays on Drive's host, as the app's web view would read any file it's given.
 */
const keep = Effect.fnUntraced(function* (document: OpenDocument, version: VersionFile) {
  const { entryPath } = version;
  const since = local.keeping();
  const { type, bytes } = yield* contentOf(document, version);
  const pdf = isPdf(entryPath, type);
  if (pdf && utf8Decode(bytes.subarray(0, 5)) !== "%PDF-") return null;
  const path = yield* local.keepFile(
    keptVersion(document, version.number),
    pdf ? "pdf" : imageExtension(entryPath),
    bytes,
    since,
  );
  return fileAt(platform().files.uri!(path), pdf);
});

function imageExtension(entryPath: string) {
  const extension = extensionOf(entryPath);
  return /^[a-z0-9]{1,8}$/.test(extension) && extension !== "pdf" ? extension : "image";
}

/**
 * Where the iPhone's own player streams a video from: Drive's file for the version, a part at a
 * time, with your Drive session to send. Only the iPhone asks; the desktop's and the web's pages
 * play Drive's link (`preview`) and never hold the session.
 */
export const stream = Effect.fnUntraced(function* (
  id: string,
  folderId?: string,
  versionNumber?: number,
) {
  if (platform().kind !== "mobile")
    return yield* Effect.fail(new Error("Only the iPhone app plays videos itself."));
  const { auth, folder, raw } = yield* documentAccess(id, folderId);
  const number = versionNumber ?? raw.currentVersion?.number;
  if (!number) return yield* Effect.fail(new Error("This document has no version yet."));
  return {
    url: `${DEFAULT_API_URL}${API}/artifacts/${ref(id)}/content?version=${number}`,
    headers: {
      authorization: `Bearer ${auth.token}`,
      ...(folder ? { "x-otterdrive-folder": folder } : {}),
    } as Record<string, string>,
  };
});

async function workbook(bytes: Uint8Array): Promise<DrivePreview> {
  const XLSX = await import("@e965/xlsx");
  const book = XLSX.read(bytes, { type: "array", cellDates: true });
  let truncated = false;
  const sheets = book.SheetNames.map((name) => {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name]!, {
      header: 1,
      defval: "",
      raw: false,
    });
    if (rows.length > MAX_ROWS) truncated = true;
    return {
      name,
      rows: rows.slice(0, MAX_ROWS).map((row) => row.map((cell) => String(cell ?? ""))),
    };
  });
  return { kind: "workbook", sheets, truncated };
}
