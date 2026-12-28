import * as ErrorReporter from "effect/ErrorReporter";
import * as S from "effect/Schema";
import {
  addBreadcrumb,
  captureException,
  captureMessage,
  getClient,
  type EventHint,
  type Breadcrumb,
  type ErrorEvent,
  type Event,
  type Options,
  type SeverityLevel,
  type TracesSamplerSamplingContext,
  type TransactionEvent,
} from "@sentry/core";

import { FailureReason } from "@otter/contracts/failures";
import { releaseChannel } from "./release-channel.ts";

export const SENTRY_DSN = {
  desktop:
    "https://bd8af1cc7fce6daa3a23c63604d1a00e@o4512364656459776.ingest.de.sentry.io/4512364728221776",
  web: "https://7f770b56a78c138844e07a6977df9b43@o4512364656459776.ingest.de.sentry.io/4512364729270352",
  relay:
    "https://e4aca7bd12ed2618a2512e44546ad947@o4512364656459776.ingest.de.sentry.io/4512364730581072",
  site: "https://45d34e7cd05cb6cc35869f8c60375764@o4512364656459776.ingest.de.sentry.io/4512499033309264",
  mail: "https://8ab23b52535e531f2b75f22d02dae47c@o4512364656459776.ingest.de.sentry.io/4512364735496272",
  agents:
    "https://9408f6131b91d434b3aa76802ad9fceb@o4512364656459776.ingest.de.sentry.io/4512499033505872",
} as const;

export type LogLevel = "debug" | "info" | "warn" | "error";

/** What an error happened in: the kind of mailbox (`provider`, `server`), the agent (`agent`). */
export type ReportTags = Record<string, string>;

/** Who an event came from: the Otter account when signed in, else this install's report id. */
export type { ReportUser } from "@otter/contracts/support";

export const TRACES_SAMPLE_RATE = 0.05;

export function reportEnvironment(version: string, release: boolean): string {
  return release ? releaseChannel(version) : "development";
}

export function errorReportOptions(opts: {
  dsn: string;
  version: string;
  release?: string;
  environment: string;
  tracesSampleRate?: number;
  allowed?: (event: Event) => boolean;
}) {
  return {
    dsn: opts.dsn || undefined,
    enabled: Boolean(opts.dsn),
    release: opts.release ?? `otter-mail@${opts.version}`,
    environment: opts.environment,
    sendClientReports: false,
    tracePropagationTargets: [],
    maxBreadcrumbs: 100,
    // Whole transactions, not streamed spans: only those pass through beforeSendTransaction.
    traceLifecycle: "static",
    tracesSampler: (context: TracesSamplerSamplingContext) =>
      context.inheritOrSampleWith(
        opts.tracesSampleRate ??
          (context.name.startsWith("ipc.handler.") ? 0.01 : TRACES_SAMPLE_RATE),
      ),
    // Requests carry sign-in tokens in their headers, cookies and bodies: those stay out.
    dataCollection: {
      userInfo: true,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    beforeBreadcrumb: scrubBreadcrumb,
    beforeSend: (event: ErrorEvent, hint?: EventHint) => {
      const failure = namedFailure(hint?.originalException);
      const report = failure && namedReport(failure, event.tags);
      if (report && !shouldReport(report.fingerprint.join("\n"), failure.error, failure.name))
        return null;
      const scrubbed = scrubEvent(
        failure
          ? {
              ...event,
              ...report,
              message: failure.name,
              exception: undefined,
              extra: undefined,
            }
          : event,
      );
      return !opts.allowed || opts.allowed(scrubbed) ? scrubbed : null;
    },
    // Traces follow the same choice, and their spans' URLs can hold tokens (an APNs device's).
    beforeSendTransaction: (event: TransactionEvent) => {
      const scrubbed = scrubEvent(event);
      return !opts.allowed || opts.allowed(scrubbed) ? scrubbed : null;
    },
  } satisfies Options;
}

/** Send held events directly: recapturing them triggers Sentry's deduplication. */
export class ConsentGate {
  private enabled: boolean | undefined;
  private held: Event[] = [];

  constructor(
    private readonly send: (event: Event) => unknown = (event) => getClient()?.sendEvent(event),
  ) {}

  set(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    const held = this.held.splice(0);
    if (enabled) for (const event of held) this.send(event);
  }

  readonly allowed = (event: Event): boolean => {
    if (this.enabled === undefined && this.held.length < 20) this.held.push(event);
    return this.enabled === true;
  };
}

/**
 * Secrets, and the names of the user's files: who and what are kept, a token would let whoever
 * reads the event in.
 */
const SCRUBBED: [RegExp, string][] = [
  [/(\/3\/device\/)[^/?#\s]+/g, "$1[redacted]"],
  [/\/[^/?#\s]+(?:@|%40)[a-z0-9.-]+\.[a-z]{2,}(?=[/?#\s]|$)/gi, "/[address]"],
  // A staged chat attachment's file is named after the user's file (core's `safeName`).
  [/(assistant-attachments[\\/])[\w.%\-+@, ()]+/g, "$1[file]"],
  // Node's file errors quote the path(s) they failed on: `ENOENT: …, open '/…/Jane's return.pdf'`.
  [/\b(E[A-Z]{2,}: [^,\n]+, \w+) '[\s\S]*$/g, "$1 '[path]'"],
  [/\b([Bb]earer|[Bb]asic)\s+[\w.~+/=-]+/g, "$1 [redacted]"],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[token]"],
  [/\bya29\.[\w.-]+|\b1\/\/[\w-]{20,}/g, "[token]"],
  // Query strings carry searches and codes; keep the address before them.
  [/(\b[a-z][\w+.-]*:\/\/[^\s?"'<>]*)\?[^\s"'<>#]*/gi, "$1"],
  // Microsoft Graph's paging tokens, on their own when a query string is reported apart.
  [/((?:\$|%24)(?:delta|skip)token=)[^\s&"'<>#]+/gi, "$1[redacted]"],
  [/[\w+=-]{48,}[\w+=.-]*/g, "[redacted]"],
];

export function scrubText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SCRUBBED) out = out.replace(pattern, replacement);
  return out.length > 2_000 ? `${out.slice(0, 2_000)}…` : out;
}

const DROPPED_KEYS = new Set([
  "vars",
  "cookies",
  "headers",
  "data",
  "query_string",
  "http.query",
  "http.fragment",
  "env",
]);
const KEPT_KEYS = new Set([
  "release",
  "environment",
  "dist",
  "sdk",
  "event_id",
  "trace_id",
  "user",
]);

export function scrubEvent<E extends Event>(event: E): E {
  const scrubbed = scrubDeep(event, 0) as E;
  if (scrubbed.request) {
    scrubbed.request = scrubbed.request.url ? { url: scrubbed.request.url } : {};
  }
  const trace = scrubbed.contexts?.trace;
  if (trace) scrubSpan(trace);
  if (scrubbed.type === "transaction") {
    for (const span of scrubbed.spans ?? []) scrubSpan(span);
  }
  return scrubbed;
}

const SPAN_FIELDS = new Set([
  "sentry.origin",
  "sentry.op",
  "sentry.sample_rate",
  "sentry.segment.name.source",
  "provider",
  "server",
  "agent",
  "kind",
  "call",
  "full",
  "rpc.method",
  "rpc.system.name",
  "http.request.method",
  "http.response.status_code",
]);

function scrubSpan(span: { origin?: string; data?: Record<string, unknown> }) {
  if (!span.data || (span.origin !== "manual" && span.origin !== "auto.http.effect")) return;
  for (const key of Object.keys(span.data)) if (!SPAN_FIELDS.has(key)) delete span.data[key];
}

function scrubDeep(value: unknown, depth: number): unknown {
  if (typeof value === "string") return scrubText(value);
  if (!value || typeof value !== "object" || depth > 12) return value;
  if (Array.isArray(value)) return value.map((item) => scrubDeep(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    // A breadcrumb's or frame's `data` is ours to keep (scrubbed); a request's is its body.
    if (DROPPED_KEYS.has(key) && !(key === "data" && depth > 1)) continue;
    out[key] = KEPT_KEYS.has(key) ? item : scrubDeep(item, depth + 1);
  }
  return out;
}

/**
 * The console repeats our own log lines, already breadcrumbs. Electron's own (a window or page's
 * events) carry the page's address: a browser tab's is the user's browsing.
 */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  if (breadcrumb.category === "console") return null;
  if (breadcrumb.category === "electron" && breadcrumb.data?.url !== undefined) {
    const { url: _url, ...data } = breadcrumb.data;
    return scrubDeep({ ...breadcrumb, data }, 2) as Breadcrumb;
  }
  return scrubDeep(breadcrumb, 2) as Breadcrumb;
}

const reported = new Map<string, number>();
const handled = new WeakSet<Error>();
const logged = new WeakSet<Error>();
export const wasLogged = (error: unknown) => error instanceof Error && logged.has(error);
const REPEAT_MS = 10 * 60_000;
const ignored = new Set([
  "AccountChanged",
  "SignInCancelledError",
  "SignInTimedOutError",
  "SyncCancelled",
  "UserError",
]);
const isFailureReason = S.is(FailureReason);
const severity = {
  Fatal: "fatal",
  Error: "error",
  Warn: "warning",
  Info: "info",
  Debug: "debug",
  Trace: "debug",
} as const;
const reportTags = new Set([
  "scope",
  "provider",
  "server",
  "agent",
  "phase",
  "stage",
  "reason",
  "status",
  "operation",
  "cause",
]);
/** What tells one failure from another of its kind. `operation` is left out: one cause can fail many. */
const GROUPED_BY = ["scope", "phase", "provider", "agent", "status", "reason", "cause"];
const groupOf = (tags: ReportTags) =>
  GROUPED_BY.flatMap((key) => (tags[key] ? [`${key}:${tags[key]}`] : []));

export function isProviderWarning(name: string) {
  return (
    name === "ProviderSignedOut" ||
    name === "ProviderOffline" ||
    name === "ProviderTimedOut" ||
    name === "ProviderRateLimited"
  );
}

function shouldReport(key: string, error?: Error, name?: string): boolean {
  if (error) {
    if (handled.has(error) || ErrorReporter.isIgnored(error) || (name && ignored.has(name)))
      return false;
    if (name === "OperationFailed" && error.cause instanceof Error) {
      const cause = namedFailure(error.cause);
      if (handled.has(error.cause) || (cause && ignored.has(cause.name))) return false;
    }
    handled.add(error);
  }
  const now = Date.now();
  if (now < (reported.get(key) ?? 0)) return false;
  if (reported.size >= 500) {
    for (const [message, expires] of reported) if (now >= expires) reported.delete(message);
    if (reported.size >= 500) return false;
  }
  reported.set(key, now + REPEAT_MS);
  return true;
}

function namedFailure(error: unknown) {
  if (!(error instanceof Error) || !("_tag" in error)) return;
  const name =
    typeof error._tag === "string" && /^[A-Z][A-Za-z0-9]{0,47}$/.test(error._tag)
      ? error._tag
      : "EffectFailure";
  return { name, error };
}

/** The innermost cause by its kind or system code, never its message. */
function causeOf(error: Error): string | undefined {
  let kind: string | undefined;
  let cause = error.cause;
  for (let depth = 0; depth < 5 && cause instanceof Error; depth++) {
    const code = "code" in cause ? cause.code : undefined;
    const name = namedFailure(cause)?.name ?? cause.name;
    if (
      typeof code === "string" &&
      /^(?:E[A-Z0-9]{2,15}|(?:ERR|SQLITE)_[A-Z0-9_]{2,40})$/.test(code)
    )
      kind = code;
    else if (name !== "Error" && /^[A-Z][A-Za-z0-9]{2,47}$/.test(name)) kind = name;
    cause = cause.cause;
  }
  return kind;
}

function detailsOf(error: Error): ReportTags {
  const details: ReportTags = {};
  const cause = causeOf(error);
  if (cause) details.cause = cause;
  if ("status" in error && Number.isInteger(error.status)) details.status = String(error.status);
  if ("reason" in error && isFailureReason(error.reason)) details.reason = error.reason;
  return details;
}

function namedReport({ name, error }: { name: string; error: Error }, tags?: Event["tags"]) {
  let level: SeverityLevel = "error";
  const values = { ...detailsOf(error), ...ErrorReporter.getAttributes(error), ...tags };
  const safe: ReportTags = { failure: name };
  for (const [key, value] of Object.entries(values)) {
    if (reportTags.has(key) && typeof value === "string" && /^[a-z0-9_:.-]{1,47}$/i.test(value))
      safe[key] = value;
  }
  if (isProviderWarning(name)) level = "warning";
  else if (ErrorReporter.severity in error) level = severity[ErrorReporter.getSeverity(error)];
  return { tags: safe, fingerprint: [name, ...groupOf(safe)], level };
}

export function reportLog(level: LogLevel, scope: string, message: string, data?: unknown): void {
  if (level === "debug") return;
  const candidate =
    data && !(data instanceof Error) && typeof data === "object" && "error" in data
      ? data.error
      : data;
  const error = candidate instanceof Error ? candidate : undefined;
  const failure = namedFailure(error);
  if (level !== "error") {
    if (error) logged.add(error);
    if (failure && (ignored.has(failure.name) || ErrorReporter.isIgnored(failure.error))) return;
    addBreadcrumb({
      category: scope,
      message: failure?.name ?? scrubText(message),
      level: level === "warn" ? "warning" : "info",
      data: failure ? namedReport(failure, { ...tagsIn(data), scope }).tags : undefined,
    });
    return;
  }
  if (failure) {
    const report = namedReport(failure, { ...tagsIn(data), scope });
    if (!shouldReport(report.fingerprint.join("\n"), failure.error, failure.name)) return;
    captureMessage(failure.name, report);
    return;
  }
  const text = scrubText(message);
  const tags = { ...tagsIn(data), scope };
  const group = groupOf(tags);
  if (!shouldReport([text, ...group].join("\n"), error)) return;
  if (error) {
    captureException(error, {
      tags,
      contexts: { log: { message: text } },
      fingerprint: ["{{ default }}", ...group],
    });
  } else {
    captureMessage(text, { level: levelIn(data), tags, fingerprint: [text, ...group] });
  }
}

/** `level: "warning"` reports something worth counting that isn't a failure of ours. */
function levelIn(data: unknown): SeverityLevel {
  return data && typeof data === "object" && "level" in data && data.level === "warning"
    ? "warning"
    : "error";
}

function tagsIn(data: unknown): ReportTags {
  const tags = data && typeof data === "object" && "tags" in data ? data.tags : null;
  if (!tags || typeof tags !== "object") return {};
  return Object.fromEntries(
    Object.entries(tags).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}
