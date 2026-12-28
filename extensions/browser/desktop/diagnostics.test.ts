import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  top: "https://shop.example.com/cart?session=SECRET#frag",
}));

vi.mock("electron", () => ({
  app: { getVersion: () => "1.2.3" },
  webContents: { fromId: () => ({ getURL: () => mocks.top }) },
}));
vi.mock("./host.ts", () => ({ host: () => ({ logger: mocks.logger }) }));

const {
  diagnosticsReport,
  errorName,
  onCompleted,
  onDocumentHeaders,
  onErrorOccurred,
  onSendHeaders,
  record,
  resetDiagnostics,
  setInstrumented,
  setupDiagnostics,
  siteOf,
  trackDiagnostics,
} = await import("./diagnostics.ts");

const SECRETS = ["SECRET", "hunter2", "frag", "/cart", "/private/path", "10.0.0.5", "intranet"];

const readReport = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({
      events: S.Array(S.Record(recordKey, S.Unknown)),
      challenges: S.Array(S.Record(recordKey, S.Unknown)),
      identity: S.Struct({
        checks: S.Record(recordKey, S.Unknown),
        productTokens: S.Array(S.String),
      }),
    }),
  ),
);
const report = (options?: Parameters<typeof diagnosticsReport>[0]) =>
  readReport(diagnosticsReport(options));

const everythingLogged = () =>
  JSON.stringify([
    mocks.logger.info.mock.calls,
    mocks.logger.warn.mock.calls,
    mocks.logger.error.mock.calls,
  ]);

beforeEach(() => {
  vi.useFakeTimers();
  resetDiagnostics();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("keeps a public host's name at most, never its path, query, credentials or a private host", () => {
  expect(siteOf("https://user:hunter2@a.example.com/x?token=SECRET#frag")).toEqual({
    site: "cross-site",
    host: "a.example.com",
  });
  expect(siteOf("https://cdn.example.com/x", "https://www.example.com/")).toEqual({
    site: "same-site",
    host: "cdn.example.com",
  });
  expect(siteOf("https://b.shop.co.uk/", "https://a.co.uk/").site).toBe("cross-site");
  expect(siteOf("https://cdn.example.com/x", "https://example.com./").site).toBe("same-site");
  for (const url of [
    "http://10.0.0.5/admin",
    "http://[::1]:8080/",
    "http://localhost:3000/",
    "https://wiki.corp/",
    "https://intranet/",
    "https://printer.local/",
    "https://printer.local./",
    "http://localhost./",
  ]) {
    expect(siteOf(url)).toEqual({ site: "private" });
  }
  expect(siteOf("chrome-extension://abc/popup.html")).toEqual({ site: "extension" });
  expect(siteOf("blob:https://a.example.com/uuid")).toEqual({ site: "other" });
});

it("names network errors from Chromium's list only", () => {
  expect(errorName("net::ERR_BLOCKED_BY_CLIENT")).toBe("ERR_BLOCKED_BY_CLIENT");
  expect(errorName("ERR_NAME_NOT_RESOLVED")).toBe("ERR_NAME_NOT_RESOLVED");
  expect(errorName("Failed to fetch https://a.example.com/?token=SECRET")).toBe("other");
});

it("records failed requests without what they asked for, and names sites only when asked", () => {
  onCompleted({
    url: "https://api.example.com/private/path?token=SECRET",
    statusCode: 500,
    resourceType: "xhr",
    webContentsId: 3,
  });
  onErrorOccurred({
    url: "https://ads.tracker.test/x.js?u=SECRET",
    error: "net::ERR_BLOCKED_BY_CLIENT",
    resourceType: "script",
    webContentsId: 3,
  });
  onErrorOccurred({
    url: "http://10.0.0.5/private/path",
    error: "net::ERR_CONNECTION_REFUSED",
    resourceType: "subFrame",
    webContentsId: 3,
  });
  const plain = diagnosticsReport();
  for (const secret of [...SECRETS, "api.example.com"]) expect(plain).not.toContain(secret);
  expect(report().events).toEqual([
    expect.objectContaining({ event: "request-failed", status: 500, site: "same-site" }),
    expect.objectContaining({ error: "ERR_BLOCKED_BY_CLIENT", site: "private" }),
    expect.objectContaining({ error: "ERR_CONNECTION_REFUSED", site: "private" }),
  ]);
  const named = diagnosticsReport({ sites: true });
  expect(named).toContain("api.example.com");
  for (const secret of SECRETS) expect(named).not.toContain(secret);
});

it("leaves routine aborts out, and counts repeats rather than repeating them", () => {
  const failing = {
    url: "https://a.example.com/poll",
    statusCode: 503,
    resourceType: "xhr",
    webContentsId: 1,
  };
  onErrorOccurred({ ...failing, error: "net::ERR_ABORTED" });
  for (let i = 0; i < 40; i++) onCompleted(failing);
  expect(report().events).toEqual([expect.objectContaining({ status: 503, count: 40 })]);
});

it("marks a challenge's Private Access Token 401 as expected, not as a cause", () => {
  onCompleted({
    url: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/pat/8f/1/abc",
    statusCode: 401,
    resourceType: "xhr",
    webContentsId: 1,
  });
  expect(report().events[0]).toMatchObject({
    vendor: "cloudflare",
    expected: "private-access-token-probe",
  });
});

const page = (headers: Record<string, string[]> = {}, statusCode = 200) => {
  const details = {
    url: "https://shop.example.com/cart?__cf_chl_tk=SECRET",
    statusCode,
    resourceType: "mainFrame",
    webContentsId: 4,
    responseHeaders: headers,
  };
  onDocumentHeaders(details);
  onCompleted(details);
};

it("follows a challenge page to the site's own: passed, served twice", () => {
  page({ "cf-mitigated": ["challenge"] }, 403);
  vi.advanceTimersByTime(4_000);
  page({ "CF-Mitigated": ["challenge"] }, 403);
  vi.advanceTimersByTime(2_000);
  page();
  expect(report().challenges).toEqual([
    expect.objectContaining({
      vendor: "cloudflare",
      kind: "interstitial",
      confidence: "high",
      outcome: "passed",
      served: 2,
      seconds: 6,
    }),
  ]);
  expect(mocks.logger.error).not.toHaveBeenCalled();
});

it("reports a challenge still loading once, as a stall, by vendor and agent only", () => {
  setInstrumented(4, true);
  page({ "cf-mitigated": ["challenge"] }, 403);
  vi.advanceTimersByTime(31_000);
  vi.advanceTimersByTime(31_000);
  expect(mocks.logger.error).toHaveBeenCalledOnce();
  expect(mocks.logger.error).toHaveBeenCalledWith(
    "browser",
    "A challenge page is still loading after 30 seconds",
    {
      level: "warning",
      tags: { vendor: "cloudflare", kind: "interstitial", instrumented: "true" },
    },
  );
  expect(report().challenges[0]).toMatchObject({
    outcome: "loading",
    stalled: true,
    instrumented: true,
  });
  for (const secret of [...SECRETS, "shop.example.com"]) {
    expect(everythingLogged()).not.toContain(secret);
  }
});

it("sees a challenge widget by its frame, and leaves its outcome unknown", () => {
  onCompleted({
    url: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/abc",
    statusCode: 200,
    resourceType: "subFrame",
    webContentsId: 4,
  });
  vi.advanceTimersByTime(60_000);
  expect(mocks.logger.error).not.toHaveBeenCalled();
  expect(report().challenges[0]).toMatchObject({
    kind: "widget",
    confidence: "medium",
    outcome: "loading",
  });
  page();
  expect(report().challenges[0]).toMatchObject({ outcome: "unknown" });
});

it("marks what happened while an agent held the tab, and scopes a report to a tab", () => {
  record({ event: "loaded", tab: 1 });
  setInstrumented(2, true);
  record({ event: "loaded", tab: 2 });
  setInstrumented(2, false);
  record({ event: "navigated", tab: 2 });
  expect(report({ tab: 2 }).events).toEqual([
    expect.objectContaining({ event: "loaded", tab: 2, instrumented: true }),
    expect.not.objectContaining({ instrumented: true }),
  ]);
});

it("keeps only the window asked for", () => {
  record({ event: "loaded", tab: 1 });
  vi.advanceTimersByTime(20 * 60_000);
  record({ event: "navigated", tab: 1 });
  expect(report({ minutes: 15 }).events).toEqual([expect.objectContaining({ event: "navigated" })]);
  expect(report({ minutes: 60 }).events).toHaveLength(2);
});

it("compares the client hints sent with the engine, without changing them", () => {
  expect(report().identity.checks.clientHintsChromiumIsEngine).toBe("no HTTPS document yet");
  setupDiagnostics({
    getUserAgent: () =>
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Otter(Dev)/0.13.60 Chrome/152.0.7977.130 Safari/537.36",
    webRequest: {
      onHeadersReceived() {},
      onCompleted() {},
      onErrorOccurred() {},
      onSendHeaders() {},
    },
  } as unknown as Electron.Session);
  expect(report().identity).toMatchObject({ productTokens: ["Otter(Dev)/0.13.60"] });
  onSendHeaders({
    url: "https://a.example.com/",
    resourceType: "mainFrame",
    requestHeaders: { "User-Agent": "Mozilla/5.0 Chrome/1.0.0.0" },
  });
  expect(report().identity.checks.clientHintsChromiumIsEngine).toBe("none sent over HTTPS");
  onSendHeaders({
    url: "https://a.example.com/?q=SECRET",
    resourceType: "mainFrame",
    requestHeaders: {
      "User-Agent": "Mozilla/5.0 Chrome/1.0.0.0",
      "sec-ch-ua": `"Chromium";v="1", "Not.A/Brand";v="99"`,
      Cookie: "sid=SECRET",
      Authorization: "Bearer SECRET",
    },
  });
  const text = diagnosticsReport();
  expect(text).not.toContain("SECRET");
  // Chromium 1 is no engine's.
  expect(report().identity.checks.clientHintsChromiumIsEngine).toBe(false);
});

it("ends a challenge left for another document, or whose page failed, without a stall", () => {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const tab = {
    id: 4,
    getURL: () => mocks.top,
    on: (name: string, listener: (...args: unknown[]) => void) => handlers.set(name, listener),
    once: (name: string, listener: (...args: unknown[]) => void) => handlers.set(name, listener),
  };
  trackDiagnostics(tab as unknown as Electron.WebContents);
  const commit = (url: string, status: number) =>
    handlers.get("did-frame-navigate")!({}, url, status, "", true);
  page({ "cf-mitigated": ["challenge"] }, 403);
  commit("https://shop.example.com/cart", 403);
  // Back to the site's page before it, from the back-forward cache: no response to see.
  commit("https://shop.example.com/", 200);
  page({ "cf-mitigated": ["challenge"] }, 403);
  handlers.get("did-fail-load")!({}, -106, "ERR_INTERNET_DISCONNECTED", mocks.top, true);
  // Given up before its page came, then Back to a cached page.
  page({ "cf-mitigated": ["challenge"] }, 403);
  handlers.get("did-fail-provisional-load")!({}, -3, "ERR_ABORTED", mocks.top, true);
  commit("https://shop.example.com/", 200);
  page({ "cf-mitigated": ["challenge"] }, 403);
  handlers.get("did-fail-load")!({}, -3, "ERR_ABORTED", mocks.top, true);
  commit("https://shop.example.com/", 200);
  vi.advanceTimersByTime(60_000);
  expect(mocks.logger.error).not.toHaveBeenCalled();
  expect(report().challenges.map((c) => c.outcome)).toEqual([
    "unknown",
    "unknown",
    "unknown",
    "unknown",
  ]);
  expect(diagnosticsReport()).not.toContain("committing");
});
