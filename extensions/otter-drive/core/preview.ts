import { getOtterUser, platform, utf8Decode } from "@otter/core/extension-kit";
import { DEFAULT_API_URL, type ApiSuccess, type ArtifactVersion } from "@otter/contracts/drive";
import type { DriveFolder, DrivePreview } from "../shared/operations.ts";
import * as local from "./local.ts";
import { documentAccess } from "./access.ts";

import { request, call } from "./transport.ts";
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
type VersionFile = Pick<ArtifactVersion, "number" | "entryPath" | "byteSize">;
type DrivePage = {
  url: string;
  expiresAt?: string;
  contentType: string;
  version: VersionFile;
};

export async function preview(
  id: string,
  folderId?: string,
  versionNumber?: number,
): Promise<DrivePreview> {
  const shownBefore = await keptWithoutAsking(id, folderId, versionNumber);
  if (shownBefore) return shownBefore;
  const { auth, folder, raw } = await documentAccess(id, folderId);
  const document = { auth, folder, id };
  const current = raw.currentVersion;
  const number = versionNumber ?? current?.number;
  const keptBefore = number ? await kept(keptVersion(document, number)) : null;
  if (keptBefore) return keptBefore;

  const known = current && current.number === number ? current : null;
  return openFromDrive(document, known, versionNumber);
}

async function openFromDrive(
  document: OpenDocument,
  known: VersionFile | null,
  versionNumber: number | undefined,
): Promise<DrivePreview> {
  if (known && readsContent(known)) return draw(document, known, "");
  const keepsKnown = known !== null && keepsVersion(known, "");
  const keptKnown = keepsKnown ? await keep(document, known) : null;
  if (keptKnown) return keptKnown;

  const page = await drivePage(document, known, versionNumber);
  const keptPage =
    !keepsKnown && keepsVersion(page.version, page.contentType)
      ? await keep(document, page.version)
      : null;
  return keptPage ?? drawnByDrive(page) ?? draw(document, page.version, page.contentType);
}

async function keptWithoutAsking(id: string, folder?: string, version?: number) {
  const user = getOtterUser()?.id;
  if (!version || !user || (await refusedHere(user, folder))) return null;
  return kept({ user, folder, id, version });
}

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

function drawnByDrive({ url, expiresAt, contentType, version }: DrivePage): DrivePreview | null {
  const kind = documentKind(contentType, version.entryPath);
  const until = expiresAt ? { expiresAt } : {};
  if (kind === "video" || kind === "image" || kind === "frame") return { kind, url, ...until };
  if (kind === "workbook" && version.byteSize > MAX_WORKBOOK)
    return { kind: "frame", url, ...until };
  return null;
}

async function drivePage(
  document: OpenDocument,
  known: VersionFile | null,
  versionNumber: number | undefined,
) {
  return (known && listedPage(document, known)) ?? askForPage(document, versionNumber);
}

function listedPage({ auth, id }: OpenDocument, version: VersionFile): DrivePage | null {
  const link = auth.cache.links.get(id);
  if (link?.version !== version.number) return null;
  const lastsAMinute = Date.parse(link.expiresAt) > Date.now() + 60_000;
  return lastsAMinute ? { ...link, version } : null;
}

async function askForPage({ auth, folder, id }: OpenDocument, version?: number) {
  const { data } = await request<ApiSuccess<DrivePage>>(
    `${API}/artifacts/${ref(id)}/preview${version ? `?version=${version}` : ""}`,
    {},
    auth,
    folder,
  );
  return data;
}

const contentOf = ({ auth, folder, id }: OpenDocument, { number, entryPath }: VersionFile) =>
  call(
    `${API}/artifacts/${ref(id)}/content?${new URLSearchParams({ path: entryPath, version: String(number) })}`,
    { headers: { accept: "*/*" } },
    auth,
    folder,
  );

async function draw(
  document: OpenDocument,
  version: VersionFile,
  listedType: string,
): Promise<DrivePreview> {
  const since = local.keeping();
  const response = await contentOf(document, version);
  const contentType = listedType || (response.headers.get("content-type") ?? "");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const shown = await drawContent(bytes, contentType, version.entryPath);
  local.saveDocument(keptVersion(document, version.number), shown, since);
  return shown;
}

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
async function refusedHere(user: string, folderId: string | undefined): Promise<boolean> {
  const list = (await local.savedList<DriveFolder[]>(user, "folders"))?.data ?? [];
  if (folderId && !list.some((f) => f.id === folderId)) return true;
  return refusal(list, { hidden: await readHidden() }, folderId) !== null;
}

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

export async function kept(version: local.Kept): Promise<DrivePreview | null> {
  const shown = await local.savedDocument<DrivePreview>(version);
  if (shown) return shown;
  const uri = platform().files.uri;
  const file = uri ? await local.keptFile(version) : null;
  return file && uri ? { kind: file.endsWith(".pdf") ? "frame" : "image", url: uri(file) } : null;
}

/**
 * Keeps the version's file and gives where it is, or null when it isn't what it said: a "PDF"
 * that isn't one stays on Drive's host, as the app's web view would read any file it's given.
 */
async function keep(document: OpenDocument, version: VersionFile): Promise<DrivePreview | null> {
  const { entryPath } = version;
  const since = local.keeping();
  const response = await contentOf(document, version);
  const pdf = isPdf(entryPath, response.headers.get("content-type") ?? "");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (pdf && utf8Decode(bytes.subarray(0, 5)) !== "%PDF-") return null;
  const path = await local.keepFile(
    keptVersion(document, version.number),
    pdf ? "pdf" : imageExtension(entryPath),
    bytes,
    since,
  );
  return { kind: pdf ? "frame" : "image", url: platform().files.uri!(path) };
}

function imageExtension(entryPath: string) {
  const extension = extensionOf(entryPath);
  return /^[a-z0-9]{1,8}$/.test(extension) && extension !== "pdf" ? extension : "image";
}

/**
 * Where the iPhone's own player streams a video from: Drive's file for the version, a part at a
 * time, with your Drive session to send. Only the iPhone asks; the desktop's and the web's pages
 * play Drive's link (`preview`) and never hold the session.
 */
export async function stream(
  id: string,
  folderId?: string,
  versionNumber?: number,
): Promise<{ url: string; headers: Record<string, string> }> {
  if (platform().kind !== "mobile") throw new Error("Only the iPhone app plays videos itself.");
  const { auth, folder, raw } = await documentAccess(id, folderId);
  const number = versionNumber ?? raw.currentVersion?.number;
  if (!number) throw new Error("This document has no version yet.");
  return {
    url: `${DEFAULT_API_URL}${API}/artifacts/${ref(id)}/content?version=${number}`,
    headers: {
      authorization: `Bearer ${auth.token}`,
      ...(folder ? { "x-otterdrive-folder": folder } : {}),
    },
  };
}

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
