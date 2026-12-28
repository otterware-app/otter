/**
 * What the browser saw go wrong, for working out why a page (a CAPTCHA, a sign-in) won't load:
 * a bounded timeline kept in memory only, made safe as it's recorded. It keeps a public site's
 * host name at most (never a path, query, IP address or private host), error codes from
 * allowlists, and nothing of what pages hold or send. Reading it changes nothing in the browser.
 */
import { app, webContents, type Session, type WebContents } from "electron";

import { host } from "./host.ts";

const MAX_EVENTS = 1_000;
const KEEP_MS = 60 * 60_000;
const MAX_CHALLENGES = 50;
const STALL_MS = 30_000;

export type Site = "same-site" | "cross-site" | "private" | "extension" | "other";
type Detail = string | number | boolean;

type Entry = {
  event: string;
  tab?: number;
  /** A public site's host name, left out of reports unless asked for. */
  host?: string;
  site?: Site;
  [detail: string]: Detail | undefined;
};

export type DiagnosticEvent = Entry & {
  at: number;
  /** An agent's debugger was attached to the tab when it happened. */
  instrumented?: true;
  count?: number;
};

type Outcome = "loading" | "passed" | "failed" | "unknown";

type Challenge = {
  tab: number;
  vendor: string;
  /** A whole page served instead of the site's, or a widget in the site's page. */
  kind: "interstitial" | "widget";
  /** How sure we are it's a challenge: a vendor's own header, or only its frame's address. */
  confidence: "high" | "medium";
  host?: string;
  started: number;
  ended?: number;
  outcome: Outcome;
  /** Times the page served the challenge (more than once: solved, then asked again). */
  served: number;
  /** Its page is on its way: the next document the tab commits is the challenge's own. */
  committing?: boolean;
  stalled?: true;
  instrumented?: true;
  status?: number;
  timer?: ReturnType<typeof setTimeout>;
};

const events: DiagnosticEvent[] = [];
const challenges: Challenge[] = [];
const instrumented = new Set<number>();
const sentHeaders: Record<"mainFrame" | "subFrame", Record<string, string>> = {
  mainFrame: {},
  subFrame: {},
};
let browserSession: Session | null = null;
/** A document was requested over HTTPS, where Chrome always sends its UA client hints. */
let secureDocumentSent = false;

const PRIVATE_SUFFIXES = /\.(local|localhost|internal|intranet|lan|home|corp|home\.arpa|test)$/;

/** Where an address is, coarsely: a public host's name, never the rest of it. */
export function siteOf(url: string, top?: string): { site: Site; host?: string } {
  const parsed = URL.parse(url);
  if (!parsed) return { site: "other" };
  if (parsed.protocol === "chrome-extension:") return { site: "extension" };
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { site: "other" };
  // A fully qualified name ends in a dot (printer.local.): the same host.
  const name = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !name.includes(".") ||
    name.startsWith("[") ||
    /^[\d.]+$/.test(name) ||
    PRIVATE_SUFFIXES.test(name)
  ) {
    return { site: "private" };
  }
  const topHost = top ? URL.parse(top)?.hostname.toLowerCase().replace(/\.$/, "") : undefined;
  return {
    site: topHost && siteKey(topHost) === siteKey(name) ? "same-site" : "cross-site",
    host: name,
  };
}

/** The registrable part of a host, near enough without the public suffix list: a.b.co.uk → b.co.uk. */
function siteKey(name: string): string {
  const labels = name.split(".");
  const short = labels.length > 2 && labels.at(-1)!.length === 2 && labels.at(-2)!.length <= 3;
  return labels.slice(short ? -3 : -2).join(".");
}

/** A Chromium network error's name (ERR_NAME_NOT_RESOLVED), or "other": never its message. */
export function errorName(text: unknown): string {
  return typeof text === "string"
    ? (/^(?:net::)?(ERR_[A-Z0-9_]+)$/.exec(text)?.[1] ?? "other")
    : "other";
}

const GONE_REASONS = new Set([
  "clean-exit",
  "abnormal-exit",
  "killed",
  "crashed",
  "oom",
  "launch-failed",
  "integrity-failure",
  "memory-eviction",
]);

const sameEvent = (a: DiagnosticEvent, b: DiagnosticEvent) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  keys.delete("at");
  keys.delete("count");
  for (const key of keys) if (a[key] !== b[key]) return false;
  return true;
};

export function record(entry: Entry): void {
  const now = Date.now();
  const event: DiagnosticEvent = {
    at: now,
    ...entry,
    ...(entry.tab !== undefined && instrumented.has(entry.tab) && { instrumented: true as const }),
  };
  const last = events.at(-1);
  // A page retrying the same failing request counts up, rather than crowding the rest out.
  if (last && now - last.at < 5_000 && sameEvent(last, event)) {
    last.count = (last.count ?? 1) + 1;
    last.at = now;
    return;
  }
  events.push(event);
  while (events.length > MAX_EVENTS || (events[0] && now - events[0].at > KEEP_MS)) events.shift();
}

/** The agents' tools say when they hold a tab's debugger, so what happens meanwhile is marked. */
export function setInstrumented(tab: number, on: boolean): void {
  if (on) instrumented.add(tab);
  else instrumented.delete(tab);
  if (!on) return;
  for (const challenge of challenges) {
    if (challenge.tab === tab && challenge.outcome === "loading") challenge.instrumented = true;
  }
}

const header = (headers: Record<string, string[]> | undefined, name: string) =>
  Object.entries(headers ?? {})
    .find(([key]) => key.toLowerCase() === name)?.[1]
    ?.join(",") ?? "";

/** A challenge's widget, by the address of its frame. */
function widgetVendor(url: string): string | null {
  const parsed = URL.parse(url);
  if (!parsed || parsed.protocol !== "https:") return null;
  const name = parsed.hostname;
  if (name === "challenges.cloudflare.com") return "cloudflare";
  if (name === "hcaptcha.com" || name.endsWith(".hcaptcha.com")) return "hcaptcha";
  if (
    (name === "www.google.com" || name === "www.recaptcha.net") &&
    parsed.pathname.startsWith("/recaptcha/")
  ) {
    return "recaptcha";
  }
  return null;
}

/**
 * Requests a challenge makes that fail by design, so a report doesn't take them for the cause:
 * Cloudflare asks for a Private Access Token and expects a 401 from browsers without one.
 */
export function expectedFailure(url: string, status: number): string | undefined {
  const path = URL.parse(url)?.pathname ?? "";
  if (status === 401 && path.includes("/cdn-cgi/challenge-platform/") && path.includes("/pat/")) {
    return "private-access-token-probe";
  }
  return undefined;
}

function openChallenge(tab: number, kind: Challenge["kind"]): Challenge | undefined {
  return challenges.find((c) => c.tab === tab && c.kind === kind && c.outcome === "loading");
}

function startChallenge(
  tab: number,
  vendor: string,
  kind: Challenge["kind"],
  confidence: Challenge["confidence"],
  name?: string,
): void {
  const challenge: Challenge = {
    tab,
    vendor,
    kind,
    confidence,
    ...(name && { host: name }),
    started: Date.now(),
    outcome: "loading",
    served: 1,
    ...(kind === "interstitial" && { committing: true }),
    ...(instrumented.has(tab) && { instrumented: true as const }),
  };
  challenges.push(challenge);
  while (challenges.length > MAX_CHALLENGES) clearTimeout(challenges.shift()!.timer);
  record({ event: "challenge-seen", tab, vendor, kind, confidence, ...(name && { host: name }) });
  // Only a whole-page challenge can be seen to finish (the site's page comes back); a widget's
  // state is inside its frame, which nothing here reads.
  if (kind !== "interstitial") return;
  challenge.timer = setTimeout(() => {
    if (challenge.outcome !== "loading") return;
    challenge.stalled = true;
    record({ event: "challenge-stalled", tab, vendor, kind, seconds: STALL_MS / 1000 });
    // A stall is not a rejection: it's counted, by vendor and whether an agent held the tab.
    host().logger.error("browser", "A challenge page is still loading after 30 seconds", {
      level: "warning",
      tags: { vendor, kind, instrumented: String(Boolean(challenge.instrumented)) },
    });
  }, STALL_MS);
  challenge.timer.unref?.();
}

function endChallenge(challenge: Challenge, outcome: Outcome, status?: number): void {
  challenge.outcome = outcome;
  challenge.ended = Date.now();
  if (status !== undefined) challenge.status = status;
  clearTimeout(challenge.timer);
  delete challenge.timer;
  const seconds = Math.round((challenge.ended - challenge.started) / 1000);
  record({
    event: "challenge-ended",
    tab: challenge.tab,
    vendor: challenge.vendor,
    kind: challenge.kind,
    outcome,
    seconds,
    served: challenge.served,
  });
  host().logger.info("browser", "Challenge ended", {
    vendor: challenge.vendor,
    kind: challenge.kind,
    outcome,
    seconds,
    served: challenge.served,
  });
}

function endChallenges(tab: number, outcome: Outcome): void {
  for (const challenge of challenges) {
    if (challenge.tab === tab && challenge.outcome === "loading") endChallenge(challenge, outcome);
  }
}

type Completed = {
  url: string;
  statusCode: number;
  resourceType: string;
  webContentsId?: number;
  responseHeaders?: Record<string, string[]>;
};

const isChallenge = (details: Completed) =>
  details.resourceType === "mainFrame" &&
  /\bchallenge\b/i.test(header(details.responseHeaders, "cf-mitigated"));

/**
 * A document's response, as its headers arrive: before the page commits, which a challenge
 * episode is matched to (its body, and onCompleted, can come after).
 */
export function onDocumentHeaders(details: Completed): void {
  const tab = details.webContentsId;
  const status = details.statusCode;
  // A redirect isn't a document.
  if (
    tab === undefined ||
    details.resourceType !== "mainFrame" ||
    (status >= 300 && status < 400)
  ) {
    return;
  }
  const challenged = isChallenge(details);
  const name = siteOf(details.url).host;
  const open = openChallenge(tab, "interstitial");
  for (const widget of challenges) {
    if (widget.tab === tab && widget.kind === "widget" && widget.outcome === "loading") {
      endChallenge(widget, "unknown");
    }
  }
  if (challenged && open && open.host === name) {
    open.served++;
    open.committing = true;
    record({ event: "challenge-served-again", tab, vendor: open.vendor, served: open.served });
  } else if (challenged) {
    if (open) endChallenge(open, "unknown");
    startChallenge(tab, "cloudflare", "interstitial", "high", name);
  } else if (open) {
    // The site's own page after the challenge: passed. Another site's: left, outcome unseen.
    endChallenge(open, open.host === name && status < 400 ? "passed" : "unknown", status);
  }
}

export function onCompleted(details: Completed): void {
  const tab = details.webContentsId;
  const top = tab === undefined ? undefined : webContents.fromId(tab)?.getURL();
  const { statusCode: status, resourceType: type } = details;
  const challenged = isChallenge(details);
  const vendor = widgetVendor(details.url);
  if (tab !== undefined && type === "subFrame") {
    if (
      vendor &&
      !challenges.some((c) => c.tab === tab && c.vendor === vendor && c.outcome === "loading")
    ) {
      startChallenge(tab, vendor, "widget", "medium", siteOf(top ?? "").host);
    }
  }
  if (status < 400) return;
  const expected = challenged ? "challenge-page" : expectedFailure(details.url, status);
  record({
    event: "request-failed",
    ...(tab !== undefined && { tab }),
    type,
    status,
    ...siteOf(details.url, top),
    ...(vendor && { vendor }),
    ...(expected && { expected }),
  });
}

export function onErrorOccurred(details: {
  url: string;
  error: string;
  resourceType: string;
  webContentsId?: number;
}): void {
  const error = errorName(details.error);
  // A request given up for another (a page navigating away): routine.
  if (error === "ERR_ABORTED") return;
  const tab = details.webContentsId;
  const top = tab === undefined ? undefined : webContents.fromId(tab)?.getURL();
  record({
    event: "request-failed",
    ...(tab !== undefined && { tab }),
    type: details.resourceType,
    error,
    ...siteOf(details.url, top),
  });
}

const CLIENT_HINTS = new Set(["user-agent", "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform"]);

/** The identity a document's request presents: its user agent and low-entropy client hints only. */
export function onSendHeaders(details: {
  url: string;
  resourceType: string;
  requestHeaders: Record<string, string>;
}): void {
  if (details.resourceType !== "mainFrame" && details.resourceType !== "subFrame") return;
  if (details.resourceType === "mainFrame" && details.url.startsWith("https:")) {
    secureDocumentSent = true;
  }
  const seen: Record<string, string> = {};
  for (const [key, value] of Object.entries(details.requestHeaders)) {
    if (CLIENT_HINTS.has(key.toLowerCase())) seen[key.toLowerCase()] = value;
  }
  sentHeaders[details.resourceType] = seen;
}

/** Listens to a page (a tab or a popup) for what its frames and renderer go through. */
export function trackDiagnostics(page: WebContents): void {
  const tab = page.id;
  let started = 0;
  page.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) started = Date.now();
  });
  page.on("did-frame-navigate", (_event, url, status, _text, isMainFrame) => {
    // Another document than the challenge's (one from the back-forward cache has no response).
    const open = isMainFrame ? openChallenge(tab, "interstitial") : undefined;
    if (open?.committing) open.committing = false;
    else if (open) endChallenge(open, "unknown");
    record({
      event: isMainFrame ? "navigated" : "frame-navigated",
      tab,
      status,
      ...siteOf(url, isMainFrame ? url : page.getURL()),
    });
  });
  page.on("did-finish-load", () => {
    record({ event: "loaded", tab, ...(started > 0 && { ms: Date.now() - started }) });
  });
  /** A challenge's page given up before it came. */
  const abandoned = (isMainFrame: boolean) => {
    const open = isMainFrame ? openChallenge(tab, "interstitial") : undefined;
    if (open?.committing) endChallenge(open, "unknown");
  };
  page.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    // -3: a load given up for another.
    if (code === -3) return abandoned(isMainFrame);
    if (isMainFrame) endChallenges(tab, "unknown");
    record({
      event: isMainFrame ? "load-failed" : "frame-load-failed",
      tab,
      code,
      error: errorName(description),
      ...siteOf(url, page.getURL()),
    });
  });
  // Electron 44 was seen reporting it as did-fail-load; its source has did-fail-provisional-load.
  page.on("did-fail-provisional-load", (_event, code, _description, _url, isMainFrame) => {
    if (code === -3) abandoned(isMainFrame);
  });
  page.on("render-process-gone", (_event, details) => {
    const reason = GONE_REASONS.has(details.reason) ? details.reason : "other";
    record({ event: "renderer-gone", tab, reason, exitCode: details.exitCode });
    endChallenges(tab, "unknown");
    host().logger.warn("browser", "A page's renderer went away", { reason });
  });
  page.on("unresponsive", () => record({ event: "unresponsive", tab }));
  page.on("responsive", () => record({ event: "responsive", tab }));
  page.once("destroyed", () => {
    endChallenges(tab, "unknown");
    instrumented.delete(tab);
  });
}

export function setupDiagnostics(ses: Session): void {
  browserSession = ses;
  const all = { urls: ["<all_urls>"] };
  // Only looks: the response goes on unchanged, whatever happens here.
  ses.webRequest.onHeadersReceived(
    { urls: ["<all_urls>"], types: ["mainFrame"] },
    (details, done) => {
      try {
        onDocumentHeaders(details);
      } finally {
        done({});
      }
    },
  );
  ses.webRequest.onCompleted(all, onCompleted);
  ses.webRequest.onErrorOccurred(all, onErrorOccurred);
  ses.webRequest.onSendHeaders(
    { urls: ["<all_urls>"], types: ["mainFrame", "subFrame"] },
    onSendHeaders,
  );
}

const major = (version: string | undefined) => version?.split(".")[0];

/**
 * The identity the browser presents next to the engine it really is: whether its user agent's
 * Chrome version is the engine's, and its client hints say the same. A diagnosis, never a change.
 */
export function identity() {
  const userAgent = browserSession?.getUserAgent() ?? "";
  const chrome = process.versions.chrome;
  const uaChrome = /\bChrome\/([\d.]+)/.exec(userAgent)?.[1];
  const hints = sentHeaders.mainFrame["sec-ch-ua"];
  const hintChromium = hints ? /"Chromium";v="(\d+)"/.exec(hints)?.[1] : undefined;
  const sentUserAgent = sentHeaders.mainFrame["user-agent"];
  return {
    engine: {
      app: app.getVersion(),
      electron: process.versions.electron,
      chrome,
      os: process.platform,
      osVersion: process.getSystemVersion?.(),
      arch: process.arch,
    },
    userAgent,
    // What sits between Chromium's own tokens: an app's name and version (Otter/0.13.60).
    productTokens:
      /like Gecko\) (.*?) ?Chrome\//.exec(userAgent)?.[1]?.split(" ").filter(Boolean) ?? [],
    lastSent: sentHeaders,
    checks: {
      userAgentChromeIsEngine: uaChrome === chrome,
      userAgentNamesNoElectron: !/\bElectron\//.test(userAgent),
      sentUserAgentIsSession:
        sentUserAgent === undefined ? "not seen yet" : sentUserAgent === userAgent,
      // Electron 44 was seen sending none at all, where Chrome sends them on every secure request.
      clientHintsChromiumIsEngine:
        hints !== undefined
          ? hintChromium === major(chrome)
          : secureDocumentSent
            ? "none sent over HTTPS"
            : "no HTTPS document yet",
    },
  };
}

/** Reports name sites only when asked: by default only their category. */
const placed = <T extends { host?: string }>(entry: T, sites: boolean): T => {
  if (sites || entry.host === undefined) return entry;
  const { host: _host, ...rest } = entry;
  return rest as T;
};

export function diagnosticsReport({
  minutes = 15,
  tab,
  sites = false,
}: { minutes?: number; tab?: number; sites?: boolean } = {}): string {
  const window = Math.min(Math.max(minutes, 1), 60);
  const since = Date.now() - window * 60_000;
  const inScope = (entry: { tab?: number }) => tab === undefined || entry.tab === tab;
  const time = (at: number) => new Date(at).toISOString();
  const report = {
    generated: time(Date.now()),
    minutes: window,
    ...(tab !== undefined && { tab }),
    about:
      "Otter's browser diagnostics: what was observed, not a diagnosis. Events marked " +
      "instrumented happened while an agent's debugger was attached to the tab. A challenge " +
      "still loading is a stall, not proof a site rejected the browser; a widget's outcome " +
      "isn't observable without reading the page, so it stays unknown. Expected failures are " +
      "ones a challenge makes by design.",
    identity: identity(),
    agentControl: [...instrumented].filter((id) => tab === undefined || id === tab),
    challenges: challenges
      .filter((c) => inScope(c) && (c.ended ?? Date.now()) >= since)
      .map(({ timer: _timer, committing: _committing, started, ended, ...c }) =>
        placed(
          {
            ...c,
            started: time(started),
            seconds: Math.round(((ended ?? Date.now()) - started) / 1000),
          },
          sites,
        ),
      ),
    events: events
      .filter((e) => inScope(e) && e.at >= since)
      .map(({ at, ...e }) => placed({ time: time(at), ...e }, sites)),
  };
  return JSON.stringify(report, null, 2);
}

/** For tests. */
export function resetDiagnostics(): void {
  events.length = 0;
  for (const challenge of challenges) clearTimeout(challenge.timer);
  challenges.length = 0;
  instrumented.clear();
  sentHeaders.mainFrame = {};
  sentHeaders.subFrame = {};
  secureDocumentSent = false;
}
