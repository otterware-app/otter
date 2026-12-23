import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Data from "effect/Data";
import * as S from "effect/Schema";
import { HttpBody, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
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
  httpClient,
  httpCause,
  hermesStep,
  Device,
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

export const hermesClient = Effect.fnUntraced(function* (
  baseUrl: string,
  key: string,
  agentModel = "",
) {
  const root = baseUrl.replace(/\/v1$/i, "");
  const client = (yield* httpClient).pipe(
    HttpClient.mapRequest((request) =>
      request.pipe(HttpClientRequest.prependUrl(root), HttpClientRequest.bearerToken(key)),
    ),
    HttpClient.transformResponse(
      Effect.catch((failure) =>
        Effect.gen(function* () {
          const error = httpCause(failure);
          if (error.message.includes("Bearer ") || error.message.includes(key))
            return yield* new OperationFailed({ message: "Invalid authorization header." });
          if (
            failure.request.method === "PATCH" &&
            error instanceof TypeError &&
            (yield* Device).kind === "web"
          )
            return yield* Effect.fail(
              new UserError(
                "Couldn't save this edit. Check that Hermes is online and allows PATCH requests from this site (CORS).",
              ),
            );
          return yield* connectionFailure(error);
        }),
      ),
    ),
    HttpClient.withScope,
  );
  return { client, baseUrl, agentModel };
});

export type Ready = Effect.Success<ReturnType<typeof hermesClient>>;

export const requireReady = Effect.fnUntraced(function* (
  settings: Pick<HermesSettings, "baseUrl" | "agentModel">,
  secrets: AgentSecrets,
) {
  const key = yield* secrets.get("key").pipe(Effect.mapError(providerFailure));
  const { baseUrl, agentModel } = settings;
  if (!baseUrl || !key)
    return yield* Effect.fail(new OperationFailed({ message: "not_configured" }));
  return yield* hermesClient(baseUrl, key, agentModel);
});

type Response = HttpClientResponse.HttpClientResponse;

export const ok = ({ status }: Response) => status >= 200 && status < 300;
export const json = (body: unknown) =>
  HttpBody.json(body).pipe(
    Effect.mapError(
      () => new OperationFailed({ message: "Couldn't prepare the request for Hermes." }),
    ),
  );

export const hermesFailure = (response: Response, message: string) =>
  Effect.map(Clock.currentTimeMillis, (now) =>
    providerRefusal(
      response.status,
      message,
      retryAt(response.headers["retry-after"] ?? null, now),
      response.status === 501 ? "NOT_IMPLEMENTED" : undefined,
    ),
  );

export const refusal = (response: Response, message: string) =>
  Effect.flatMap(hermesFailure(response, message), Effect.fail);

export const answer = <A>(response: Response, schema: S.ConstraintDecoder<A>) =>
  HttpClientResponse.schemaBodyJson(schema)(response).pipe(
    Effect.mapError(
      () => new OperationFailed({ message: "Hermes returned an unreadable response." }),
    ),
  );

export const field = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const failure = S.Struct({ error: S.optional(S.Union([S.String, S.Struct({ message: field })])) });
export const readError = (response: Response, fallback = `HTTP ${response.status}`) =>
  answer(response, failure).pipe(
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
  const response = yield* ready.client.post(`/v1/runs/${encodeURIComponent(runId)}/${action}`, {
    body: yield* json(body),
  });
  if (response.status === 409) return yield* new RunConflict();
  if (!ok(response)) return yield* refusal(response, yield* readError(response));
}, Effect.scoped);

export function readSse<A>(
  open: ReturnType<Ready["client"]["execute"]>,
  ms: number,
  decode: (value: unknown) => Option.Option<A>,
) {
  return Stream.unwrap(
    Effect.map(open, (response): Stream.Stream<Uint8Array, ProviderFailure> =>
      ok(response)
        ? response.stream.pipe(
            Stream.mapError(() => new ProviderOffline({ message: "Stream closed" })),
          )
        : Stream.fromEffect(refusal(response, `http_${response.status}`)),
    ),
  ).pipe(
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
        return [[], Option.toArray(decode(data.join("\n")))];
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
  schema: S.ConstraintDecoder<A>,
) {
  const response = yield* ready.client.get(path);
  if (!ok(response)) return yield* refusal(response, yield* readError(response));
  return yield* answer(response, schema);
}, Effect.scoped);

const messages = S.Struct({
  data: S.optional(
    S.NullOr(S.Array(rawMessage.pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))))),
  ),
});
const sessions = S.Struct({
  data: S.optional(
    S.NullOr(S.Array(rawSession.pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))))),
  ),
});

/** Oldest first: the whole session, or (`latest`) its last messages. */
export function rawMessages(ready: Ready, sessionId: string, latest?: number) {
  const page = latest ? `order=latest&limit=${latest}` : "order=oldest&limit=500";
  return read(
    ready,
    `/api/sessions/${encodeURIComponent(sessionId)}/messages?${page}`,
    messages,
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
    sessions,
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

export const connectedPlatforms = Effect.fnUntraced(
  function* (ready: Ready) {
    const response = yield* ready.client.get("/health/detailed");
    if (!ok(response)) return [];
    const body = yield* answer(response, health);
    return Object.entries(body.platforms ?? {})
      .filter(([, p]) => p.state === "connected")
      .map(([name]) => name);
  },
  Effect.scoped,
  timeout(PROBE_TIMEOUT_MS),
);

export const sessionAnswer = S.Struct({ session: S.optional(S.NullOr(rawSession)) });

export const sessionOf = Effect.fnUntraced(
  function* (ready: Ready, sessionId: string) {
    const response = yield* ready.client.get(`/api/sessions/${encodeURIComponent(sessionId)}`);
    if (!ok(response))
      return yield* refusal(response, yield* readError(response)).pipe(
        Effect.catchTag("ProviderNotFound", () => Effect.succeed(null)),
      );
    return (yield* answer(response, sessionAnswer)).session ?? null;
  },
  Effect.scoped,
  timeout(PROBE_TIMEOUT_MS),
);
