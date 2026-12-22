import { app, protocol } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";

export const RENDERER_SCHEME = "ottermail";
const RENDERER_HOST = "app";

const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim().replace(/\/+$/, "") || null;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

export function getPreloadPath(): string {
  return path.join(__dirname, "preload.cjs");
}

function rendererRoot(): string {
  const candidates = [
    path.join(app.getAppPath(), "renderer"),
    path.resolve(__dirname, "..", "..", "otter-web", "dist"),
  ];
  return candidates.find((dir) => fs.existsSync(path.join(dir, "index.html"))) ?? candidates[0]!;
}

/** Must run before app `ready`: lets the renderer scheme behave like https. */
export function registerRendererScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: RENDERER_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        // Each launch reuses V8's compiled code instead of compiling the app's scripts again.
        codeCache: true,
      },
    },
  ]);
}

type CachedAsset = { body: Uint8Array; headers: Record<string, string> };

function assetHeaders(filePath: string, relative: string): Record<string, string> {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const headers: Record<string, string> = { "Content-Type": contentType };
  if (relative.startsWith("assets/")) {
    headers["Cache-Control"] = "public, max-age=31536000, immutable";
  }
  return headers;
}

export function handleRendererProtocol(): void {
  if (devServerUrl) return;
  const root = rendererRoot();
  const cache = new Map<string, CachedAsset>();
  // Pre-warm index.html so the very first navigation resolves with zero disk I/O wait.
  try {
    const indexPath = path.join(root, "index.html");
    const body = new Uint8Array(fs.readFileSync(indexPath));
    cache.set("index.html", { body, headers: assetHeaders(indexPath, "index.html") });
  } catch {
    // Falls through to async read if absent.
  }

  protocol.handle(RENDERER_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== RENDERER_HOST) return new Response("Not found", { status: 404 });
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
    const cached = cache.get(relative);
    if (cached)
      return new Response(cached.body as BodyInit, { status: 200, headers: cached.headers });

    const filePath = path.resolve(root, relative);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      return new Response("Forbidden", { status: 403 });
    }
    try {
      const body = new Uint8Array(await fs.promises.readFile(filePath));
      const headers = assetHeaders(filePath, relative);
      // Cache small/medium startup bundles and index.html in memory for instant reloads/new windows.
      if (body.byteLength <= 2_500_000 && cache.size < 48) {
        cache.set(relative, { body, headers });
      }
      return new Response(body as BodyInit, { status: 200, headers });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

export function getWindowUrl(htmlFileName: string): string {
  if (devServerUrl) return `${devServerUrl}/${htmlFileName}`;
  return `${RENDERER_SCHEME}://${RENDERER_HOST}/${htmlFileName}`;
}
