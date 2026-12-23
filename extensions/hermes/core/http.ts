import * as Effect from "effect/Effect";
import * as Data from "effect/Data";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as Stream from "effect/Stream";
import * as Duration from "effect/Duration";
import {
  OperationFailed,
  ProviderTimedOut,
  ProviderOffline,
  type ProviderFailure,
} from "@otter/contracts/failures";
import {
  attempt,
  hermesStep,
  platform,
  UserError,
  connectionFailure,
  providerRefusal,
  providerFailure,
  retryAt,
  type AgentSecrets,
  type ChatSession,
  type ChatSessionMessage,
} from "@otter/core/extension-kit";

import type { HermesSettings } from "./settings.ts";

export const PROBE_TIMEOUT_MS = 4_000;

export const timeout = (duration: number) =>
  Effect.timeoutOrElse({
    duration,
    orElse: () =>
      Effect.fail(
        new ProviderTimedOut({
          message: `Operation timed out after '${Duration.format(Duration.millis(duration))}'`,
        }),
      ),
  });

export function normalizeHermesBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  return /\/v1$/i.test(trimmed) ? trimmed : `${trimmed}/v1`;
}

export function apiRoot(baseUrl: string): string {
  return baseUrl.replace(/\/v1$/i, "");
}

export function authHeaders(key: string, json = false): Record<string, string> {
  return {
    Authorization: `Bearer ${key}`,
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

export type Ready = {
  baseUrl: string;
  root: string;
  key: string;
  agentModel: string;
};

export const requireReady = Effect.fnUntraced(function* (
  settings: Pick<HermesSettings, "baseUrl" | "agentModel">,
  secrets: AgentSecrets,
) {
  const key = yield* secrets.get("key").pipe(Effect.mapError(providerFailure));
  const { baseUrl, agentModel } = settings;
  if (!baseUrl || !key)
    return yield* Effect.fail(new OperationFailed({ message: "not_configured" }));
  return { baseUrl, root: apiRoot(baseUrl), key, agentModel };
});

export const request = (url: string, init: RequestInit) =>
  attempt((signal) => fetch(url, { ...init, signal })).pipe(
    Effect.mapError((error) => {
      if (error.message.includes("Bearer "))
        return new OperationFailed({ message: "Invalid authorization header." });
      if (init.method === "PATCH" && error instanceof TypeError && platform().kind === "web")
        return new UserError(
          "Couldn't save this edit. Check that Hermes is online and allows PATCH requests from this site (CORS).",
        );
      return connectionFailure(error);
    }),
  );

export const hermesFailure = (response: Response, message: string) =>
  providerRefusal(
    response.status,
    message,
    retryAt(response.headers.get("retry-after")),
    response.status === 501 ? "NOT_IMPLEMENTED" : undefined,
  );

export const refusal = (response: Response, message: string) =>
  Effect.fail(hermesFailure(response, message));

export const answer = <A>(
  response: Response,
  decode: (value: unknown) => Effect.Effect<A, Error>,
) =>
  attempt((): Promise<unknown> => response.json()).pipe(
    Effect.flatMap(decode),
    Effect.mapError(providerFailure),
  );

export const field = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const failure = S.Struct({ error: S.optional(S.Union([S.String, S.Struct({ message: field })])) });
const readFailure = S.decodeUnknownEffect(failure);
export const readError = (response: Response, fallback = `HTTP ${response.status}`) =>
  answer(response, readFailure).pipe(
    Effect.map(({ error }) => (typeof error === "string" ? error : error?.message) ?? fallback),
    Effect.orElseSucceed(() => fallback),
  );

class RunConflict extends Data.TaggedError("RunConflict") {}

export const runAction = Effect.fnUntraced(function* (
  ready: Ready,
  runId: string,
  action: "approval" | "steer",
  body: Record<string, unknown>,
) {
  const response = yield* request(`${ready.root}/v1/runs/${encodeURIComponent(runId)}/${action}`, {
    method: "POST",
    headers: authHeaders(ready.key, true),
    body: JSON.stringify(body),
  });
  if (response.status === 409) return yield* new RunConflict();
  if (!response.ok) return yield* refusal(response, yield* readError(response));
});

export function readSse<A>(
  open: ReturnType<typeof request>,
  ms: number,
  decode: (value: unknown) => Option.Option<A>,
) {
  return Stream.fromEffect(open).pipe(
    Stream.flatMap((response): Stream.Stream<Uint8Array, ProviderFailure> => {
      const body = response.body;
      if (!response.ok || !body)
        return Stream.fail(hermesFailure(response, `http_${response.status}`));
      return Stream.fromReadableStream({
        evaluate: () => body,
        onError: () => new ProviderOffline({ message: "Stream closed" }),
      });
    }),
    Stream.timeoutOrElse({
      duration: ms,
      orElse: () => Stream.fail(new ProviderTimedOut({ message: "timeout" })),
    }),
    Stream.decodeText(),
    Stream.splitLines,
    Stream.mapAccum(
      (): string[] => [],
      (data, line) => {
        if (line.startsWith("data:")) data.push(line.slice(5).trim());
        if (line || !data.length) return [data, []];
        const json = data.join("\n");
        if (json === "[DONE]") return [[], []];
        try {
          const frame = decode(JSON.parse(json));
          return [[], Option.toArray(frame)];
        } catch {
          return [[], []];
        }
      },
    ),
  );
}

const part = S.Struct({ type: field, text: field });
const contentSchema = S.Union([
  S.String,
  part,
  S.mutable(
    S.Array(S.Union([S.String, part]).pipe(S.catchDecoding(() => Effect.succeed(Option.some(""))))),
  ),
]);
const readContentSchema = S.decodeUnknownOption(contentSchema);

export function contentText(content: unknown): string {
  const value = Option.getOrUndefined(readContentSchema(content));
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return value?.text ?? "";
  return value
    .map((p) =>
      typeof p === "string"
        ? p
        : p.type === "text" || p.type === "output_text" || p.type === "input_text"
          ? (p.text ?? "")
          : "",
    )
    .join("");
}

const time = S.optional(S.Union([S.Finite, S.String])).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const rawSession = S.Struct({
  id: S.optional(S.Union([S.String, S.Finite])).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  title: field,
  source: field,
  last_active: time,
  started_at: time,
  ended_at: time,
  end_reason: field,
  message_count: time,
  preview: field,
  model: field,
});
export type RawSession = typeof rawSession.Type;

export function toMillis(value: number | string | null | undefined): number {
  if (value == null) return 0;
  const n = typeof value === "number" ? value : Date.parse(value) || Number(value);
  if (!Number.isFinite(n)) return 0;
  // The gateway stores epoch seconds (float); ISO strings already parse to ms.
  return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
}

export function toSession(raw: RawSession): ChatSession {
  return {
    id: String(raw.id ?? ""),
    title: raw.title ? String(raw.title) : null,
    source: String(raw.source ?? "api_server"),
    lastActive: toMillis(raw.last_active) || toMillis(raw.started_at),
    messageCount: Number(raw.message_count ?? 0) || 0,
    preview: raw.preview ? String(raw.preview) : null,
  };
}

const tool = S.Struct({ name: field, arguments: field });
const rawMessage = S.Struct({
  id: S.optional(S.Finite).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  timestamp: time,
  role: field,
  content: S.optional(S.Unknown),
  tool_name: field,
  tool_calls: S.optional(
    S.Array(
      S.Struct({
        ...tool.fields,
        function: S.optional(tool).pipe(
          S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
        ),
      }).pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))),
    ),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
});
export type RawMessage = typeof rawMessage.Type;

export function toMessage(m: RawMessage): ChatSessionMessage {
  const role = m.role === "user" || m.role === "assistant" || m.role === "tool" ? m.role : "system";
  const toolCalls = (m.tool_calls ?? [])
    .filter((call) => call.function?.name ?? call.name)
    .map((call) =>
      hermesStep(
        call.function?.name ?? call.name ?? "",
        call.function?.arguments ?? call.arguments,
      ),
    );
  return {
    role,
    text: contentText(m.content),
    ...(m.tool_name ? { toolName: String(m.tool_name) } : {}),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}

const read = Effect.fnUntraced(function* <A>(
  ready: Ready,
  path: string,
  decode: (value: unknown) => Effect.Effect<A, Error>,
) {
  const response = yield* request(ready.root + path, { headers: authHeaders(ready.key) });
  if (!response.ok) return yield* refusal(response, yield* readError(response));
  return yield* answer(response, decode);
});

const messages = S.Struct({
  data: S.optional(
    S.NullOr(S.Array(rawMessage.pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))))),
  ),
});
const readMessages = S.decodeUnknownEffect(messages);
const sessions = S.Struct({
  data: S.optional(
    S.NullOr(S.Array(rawSession.pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))))),
  ),
});
const readSessions = S.decodeUnknownEffect(sessions);

/** Oldest first: the whole session, or (`latest`) its last messages. */
export function rawMessages(ready: Ready, sessionId: string, latest?: number) {
  const page = latest ? `order=latest&limit=${latest}` : "order=oldest&limit=500";
  return read(
    ready,
    `/api/sessions/${encodeURIComponent(sessionId)}/messages?${page}`,
    readMessages,
  ).pipe(
    timeout(10_000),
    Effect.map((body) => body.data ?? []),
  );
}

export const sessionMessages = (ready: Ready, sessionId: string) =>
  rawMessages(ready, sessionId).pipe(Effect.map((rows) => rows.map(toMessage)));

export function listSessions(ready: Ready, limit: number, source?: string) {
  return read(
    ready,
    `/api/sessions?${source ? `source=${source}&` : ""}limit=${limit}`,
    readSessions,
  ).pipe(
    timeout(10_000),
    Effect.map((body) => body.data ?? []),
  );
}

const health = S.Struct({
  platforms: S.optional(
    S.NullOr(
      S.Record(
        recordKey,
        S.Struct({ state: field }).pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))),
      ),
    ),
  ),
});
const readHealth = S.decodeUnknownEffect(health);

export const connectedPlatforms = Effect.fnUntraced(function* (ready: Ready) {
  const response = yield* request(ready.root + "/health/detailed", {
    headers: authHeaders(ready.key),
  });
  if (!response.ok) return [];
  const body = yield* answer(response, readHealth);
  return Object.entries(body.platforms ?? {})
    .filter(([, p]) => p.state === "connected")
    .map(([name]) => name);
}, timeout(PROBE_TIMEOUT_MS));

const sessionAnswer = S.Struct({ session: S.optional(S.NullOr(rawSession)) });
export const readSessionAnswer = S.decodeUnknownEffect(sessionAnswer);

export const sessionOf = Effect.fnUntraced(function* (ready: Ready, sessionId: string) {
  const response = yield* request(`${ready.root}/api/sessions/${encodeURIComponent(sessionId)}`, {
    headers: authHeaders(ready.key),
  });
  if (!response.ok)
    return yield* refusal(response, yield* readError(response)).pipe(
      Effect.catchTag("ProviderNotFound", () => Effect.succeed(null)),
    );
  return (yield* answer(response, readSessionAnswer)).session ?? null;
}, timeout(PROBE_TIMEOUT_MS));
