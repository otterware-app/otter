import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Schedule from "effect/Schedule";
import * as Effect from "effect/Effect";
import puppeteer from "@cloudflare/puppeteer";
import Papa from "papaparse";
import { decodeFirst } from "./database";
import { documentKind } from "../lib/document-kind";
import { signContentGrant } from "./content";
import type { Env } from "./types";
import { storageFor } from "./storage";

const ThumbnailEntry = S.Struct({
  content_type: S.String,
  r2_key: S.String,
  storage_backend_id: S.NullOr(S.String),
});
type ThumbnailEntry = typeof ThumbnailEntry.Type;

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function columnName(index: number): string {
  let value = index + 1;
  let output = "";
  while (value > 0) {
    value -= 1;
    output = String.fromCharCode(65 + (value % 26)) + output;
    value = Math.floor(value / 26);
  }
  return output;
}

export function spreadsheetThumbnailHtml(rows: unknown[][]): string {
  const visibleRows = rows.slice(0, 18);
  const columns = Math.max(
    6,
    Math.min(
      10,
      visibleRows.reduce((maximum, row) => Math.max(maximum, row.length), 0),
    ),
  );
  const bodyRows = Array.from(
    { length: Math.max(visibleRows.length, 18) },
    (_, index) => visibleRows[index] ?? [],
  );
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fff;color:#202124;font-family:Arial,sans-serif}
    table{width:max-content;min-width:100%;border-collapse:separate;border-spacing:0;table-layout:fixed;font-size:18px}
    th,td{height:39px;min-width:170px;max-width:250px;overflow:hidden;border-right:1px solid #dadce0;border-bottom:1px solid #dadce0;padding:6px 9px;text-align:left;text-overflow:ellipsis;white-space:nowrap}
    thead th{height:34px;background:#f8f9fa;color:#5f6368;font-weight:600;text-align:center}
    tbody th,.corner{width:54px;min-width:54px;background:#f8f9fa;color:#5f6368;font-weight:500;text-align:right}
  </style></head><body><table><thead><tr><th class="corner"></th>${Array.from(
    { length: columns },
    (_, index) => `<th>${columnName(index)}</th>`,
  ).join("")}</tr></thead><tbody>${bodyRows
    .map(
      (row, rowIndex) =>
        `<tr><th>${rowIndex + 1}</th>${Array.from(
          { length: columns },
          (_, columnIndex) => `<td>${escapeHtml(row[columnIndex])}</td>`,
        ).join("")}</tr>`,
    )
    .join("")}</tbody></table></body></html>`;
}

const spreadsheetRows = Effect.fnUntraced(function* (
  contentType: string,
  entryPath: string,
  bytes: ArrayBuffer,
): Effect.fn.Return<unknown[][] | null, Error> {
  const kind = documentKind(contentType, entryPath);
  if (kind === "csv" || kind === "tsv") {
    return Papa.parse<unknown[]>(new TextDecoder().decode(bytes), {
      delimiter: kind === "tsv" ? "\t" : "",
    }).data;
  }
  if (kind === "workbook") {
    const XLSX = yield* attempt(() => import("@e965/xlsx"));
    const workbook = yield* evaluate(() => XLSX.read(bytes, { type: "array", cellDates: true }));
    const firstSheet = workbook.SheetNames[0];
    return firstSheet
      ? XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[firstSheet]!, {
          header: 1,
          defval: null,
          raw: false,
        })
      : [];
  }
  return null;
});

export function isVideo(contentType: string, entryPath: string): boolean {
  return documentKind(contentType, entryPath) === "video";
}

const launchBrowser = (env: Env) =>
  attempt(() => puppeteer.launch(env.BROWSER)).pipe(
    Effect.retry({ times: 2, schedule: Schedule.exponential(5000) }),
  );

export const generateThumbnail = Effect.fnUntraced(function* (
  env: Env,
  artifactId: string,
  versionId: string,
  entryPath: string,
): Effect.fn.Return<string, Error | SqlError, D1Client> {
  const sql = yield* D1Client;

  const token = yield* signContentGrant(env, {
    principal: { service: true },
    artifactId,
    versionId,
    entryPath,
  });
  const url = new URL(`/raw/session/${token}`, env.CONTENT_URL).toString();
  const entry =
    yield* sql`SELECT content_type, r2_key, storage_backend_id FROM artifact_file WHERE version_id = ${versionId} AND path = ${entryPath}`.pipe(
      decodeFirst(ThumbnailEntry),
    );
  const video = entry ? isVideo(entry.content_type, entryPath) : false;
  let sheetRows: unknown[][] | null = null;
  if (entry && !video) {
    const object = yield* (yield* storageFor(env, entry.storage_backend_id)).get(entry.r2_key);
    if (object) {
      sheetRows = yield* spreadsheetRows(
        entry.content_type,
        entryPath,
        yield* attempt(() => new Response(object.body).arrayBuffer()),
      );
    }
  }
  const screenshot = yield* Effect.acquireUseRelease(
    launchBrowser(env),
    (browser) =>
      Effect.gen(function* () {
        const page = yield* attempt(() => browser.newPage());
        yield* attempt(() => page.setViewport({ width: 1200, height: 750, deviceScaleFactor: 1 }));
        if (sheetRows) {
          yield* attempt(() =>
            page.setContent(spreadsheetThumbnailHtml(sheetRows), {
              waitUntil: "load",
            }),
          );
        } else if (video) {
          // The browser shows a video on its own media page; pause it on a
          // frame a little way in, filling the shot.
          yield* attempt(() => page.goto(url, { waitUntil: "load", timeout: 25_000 }));
          yield* attempt(() =>
            page.evaluate(
              () =>
                new Promise<void>((resolve, reject) => {
                  const player = document.querySelector("video");
                  if (!player) return reject(new Error("No video element"));
                  const timeout = setTimeout(
                    () => reject(new Error("The video did not load")),
                    15_000,
                  );
                  const done = () => {
                    clearTimeout(timeout);
                    resolve();
                  };
                  player.autoplay = false;
                  player.muted = true;
                  player.controls = false;
                  player.pause();
                  document.body.style.cssText = "margin:0;background:#000";
                  player.style.cssText =
                    "position:fixed;inset:0;width:100vw;height:100vh;object-fit:cover";
                  player.addEventListener("error", () => {
                    clearTimeout(timeout);
                    reject(new Error("The video could not be decoded"));
                  });
                  const seek = () => {
                    const duration = Number.isFinite(player.duration) ? player.duration : 0;
                    const time = Math.min(1, duration / 10);
                    if (time <= 0 || player.currentTime === time) return done();
                    player.addEventListener("seeked", done, { once: true });
                    player.currentTime = time;
                  };
                  if (player.readyState >= 2) seek();
                  else player.addEventListener("loadeddata", seek, { once: true });
                }),
            ),
          );
        } else {
          yield* attempt(() => page.goto(url, { waitUntil: "networkidle2", timeout: 25_000 }));
        }
        yield* attempt(() =>
          page.evaluate(
            () =>
              new Promise<void>((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
              }),
          ),
        );
        yield* Effect.sleep(200);
        return yield* attempt(() =>
          page.screenshot({
            type: "jpeg",
            quality: 72,
          }),
        );
      }).pipe(
        Effect.mapError(
          (error) =>
            new Error(
              `Browser Run screenshot failed: ${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            ),
        ),
      ),
    (browser) => attempt(() => browser.close()),
  );

  // The thumbnail shows the document, so it stays where the document is.
  const r2Key = `previews/${artifactId}/${versionId}.jpg`;
  const backendId = entry?.storage_backend_id ?? null;
  yield* (yield* storageFor(env, backendId)).put(r2Key, new Uint8Array(screenshot), {
    contentType: "image/jpeg",
    size: screenshot.byteLength,
    cacheControl: "private",
  });
  yield* sql`UPDATE artifact_version SET preview_r2_key = ${r2Key}, preview_storage_backend_id = ${backendId}
      WHERE id = ${versionId} AND artifact_id = ${artifactId}`;
  return r2Key;
});
