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

export function documentKind(contentType: string, entryPath: string): DrivePreview["kind"] {
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const extension = entryPath.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "tsv" || type === "text/tab-separated-values") return "table";
  if (extension === "csv" || type === "text/csv") return "table";
  if (
    extension === "xlsx" ||
    type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  )
    return "workbook";
  if (extension === "md" || extension === "markdown" || type === "text/markdown") return "markdown";
  if (extension === "txt" || extension === "json" || type === "text/plain") return "text";
  if (type.startsWith("video/") || ["mp4", "m4v", "webm", "mov", "ogv"].includes(extension))
    return "video";
  if (type.startsWith("image/") || IMAGES.has(extension)) return "image";
  return "frame";
}

const IMAGES = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "heic",
  "heif",
  "avif",
  "bmp",
  "tif",
  "tiff",
]);

export async function preview(
  id: string,
  folderId?: string,
  versionNumber?: number,
): Promise<DrivePreview> {
  // Drawn here before, on this account, while its drive is on (as this device last saw them): a
  // version never changes, so it's shown again with nothing asked of Drive or the relay.
  const user = getOtterUser()?.id;
  const shownBefore =
    versionNumber && user && !(await refusedHere(user, folderId))
      ? await kept({ user, folder: folderId, id, version: versionNumber })
      : null;
  if (shownBefore) return shownBefore;
  const { auth, folder, raw } = await documentAccess(id, folderId);
  const current = raw.currentVersion;
  const number = versionNumber ?? current?.number;
  const keptBefore = number ? await kept({ user: auth.user, folder, id, version: number }) : null;
  if (keptBefore) return keptBefore;

  let target: { number: number; entryPath: string; contentType: string };
  const known = current && current.number === number ? current : null;
  const drawn = known ? documentKind("", known.entryPath) : null;
  if (
    known &&
    drawn &&
    !["video", "image", "frame"].includes(drawn) &&
    known.byteSize <= MAX_WORKBOOK
  ) {
    target = { number: known.number, entryPath: known.entryPath, contentType: "" };
  } else {
    let tried = false;
    if (known && drawn && keeps(drawn, known.entryPath, "", known.byteSize)) {
      tried = true;
      const file = await keep(auth, folder, id, known.number, known.entryPath);
      if (file) return file;
    }
    // The link a list came with, while it has a minute left; else Drive's for this version.
    const link = auth.cache.links.get(id);
    const listed =
      known &&
      link &&
      link.version === known.number &&
      Date.parse(link.expiresAt) > Date.now() + 60_000
        ? {
            url: link.url,
            expiresAt: link.expiresAt,
            contentType: link.contentType,
            version: known,
          }
        : null;
    const page =
      listed ??
      (
        await request<
          ApiSuccess<{
            url: string;
            expiresAt?: string;
            contentType: string;
            version: ArtifactVersion;
          }>
        >(
          `${API}/artifacts/${ref(id)}/preview${versionNumber ? `?version=${versionNumber}` : ""}`,
          {},
          auth,
          folder,
        )
      ).data;
    const { url, expiresAt, contentType } = page;
    const { entryPath, byteSize } = page.version;
    const kind = documentKind(contentType, entryPath);
    if (!tried && keeps(kind, entryPath, contentType, byteSize)) {
      const file = await keep(auth, folder, id, page.version.number, entryPath);
      if (file) return file;
    }
    if (
      kind === "video" ||
      kind === "image" ||
      kind === "frame" ||
      (kind === "workbook" && byteSize > MAX_WORKBOOK)
    )
      return {
        kind: kind === "workbook" ? "frame" : kind,
        url,
        ...(expiresAt ? { expiresAt } : {}),
      };
    target = { number: page.version.number, entryPath, contentType };
  }

  const { entryPath } = target;
  const since = local.keeping();
  const params = new URLSearchParams({ path: entryPath, version: String(target.number) });
  const response = await call(
    `${API}/artifacts/${ref(id)}/content?${params}`,
    { headers: { accept: "*/*" } },
    auth,
    folder,
  );
  const contentType = target.contentType || (response.headers.get("content-type") ?? "");
  const kind = documentKind(contentType, entryPath);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const tsv = /\.tsv$/i.test(entryPath) || contentType.includes("tab-separated");
  const shown: DrivePreview =
    kind === "workbook"
      ? await workbook(bytes)
      : {
          kind: kind === "table" || kind === "markdown" ? kind : "text",
          ...(kind === "table" ? { delimiter: tsv ? "\t" : "," } : {}),
          text: new TextDecoder().decode(bytes.subarray(0, MAX_TEXT)),
          truncated: bytes.length > MAX_TEXT,
        };
  local.saveDocument({ user: auth.user, folder, id, version: target.number }, shown, since);
  return shown;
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
  /\.pdf$/i.test(entryPath) ||
  contentType.split(";")[0]?.trim().toLowerCase() === "application/pdf";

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
async function keep(
  auth: Session,
  folder: string | undefined,
  id: string,
  number: number,
  entryPath: string,
): Promise<DrivePreview | null> {
  const since = local.keeping();
  const params = new URLSearchParams({ path: entryPath, version: String(number) });
  const response = await call(
    `${API}/artifacts/${ref(id)}/content?${params}`,
    { headers: { accept: "*/*" } },
    auth,
    folder,
  );
  const pdf = isPdf(entryPath, response.headers.get("content-type") ?? "");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (pdf && utf8Decode(bytes.subarray(0, 5)) !== "%PDF-") return null;
  const extension = entryPath.split(".").pop()?.toLowerCase() ?? "";
  const path = await local.keepFile(
    { user: auth.user, folder, id, version: number },
    pdf ? "pdf" : /^[a-z0-9]{1,8}$/.test(extension) && extension !== "pdf" ? extension : "image",
    bytes,
    since,
  );
  return { kind: pdf ? "frame" : "image", url: platform().files.uri!(path) };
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
