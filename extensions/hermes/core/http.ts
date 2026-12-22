import * as Effect from "effect/Effect";
import { z } from "zod";
import * as Stream from "effect/Stream";
import * as Data from "effect/Data";
import { evaluate, attempt, hermesStep, platform, UserError } from "@otter/core/extension-kit";
import type { AgentSecrets, ChatSession, ChatSessionMessage } from "@otter/core/extension-kit";

import type { HermesSettings } from "./settings.ts";

export const PROBE_TIMEOUT_MS = 4_000;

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
  const key = yield* secrets.get("key");
  const { baseUrl, agentModel } = settings;
  if (!baseUrl || !key) return yield* Effect.fail(new Error("not_configured"));
  return { baseUrl, root: apiRoot(baseUrl), key, agentModel };
});

export const request = (url: string, init: RequestInit) =>
  attempt((signal) => fetch(url, { ...init, signal })).pipe(
    Effect.mapError((error) => {
      if (error.message.includes("Bearer ")) return new Error("Invalid authorization header.");
      if (init.method === "PATCH" && error instanceof TypeError && platform().kind === "web")
        return new UserError(
          "Couldn't save this edit. Check that Hermes is online and allows PATCH requests from this site (CORS).",
        );
      return error;
    }),
  );

export const answer = <A>(response: Response, schema: z.ZodType<A>) =>
  attempt((): Promise<unknown> => response.json()).pipe(
    Effect.flatMap((value) => evaluate(() => schema.parse(value))),
  );

export const field = z.string().optional().catch(undefined);
const failure = z.object({ error: z.union([z.string(), z.object({ message: field })]).optional() });
export const readError = (response: Response, fallback = `HTTP ${response.status}`) =>
  answer(response, failure).pipe(
    Effect.map(({ error }) => (typeof error === "string" ? error : error?.message) ?? fallback),
    Effect.orElseSucceed(() => fallback),
  );

class Silent extends Data.TaggedError("Silent") {}
class StreamRefused extends Data.TaggedError("StreamRefused")<{ status: number }> {}

export function readSse<A>(
  open: Effect.Effect<Response, Error>,
  ms: number,
  schema: z.ZodType<A>,
): Stream.Stream<A, Error | Silent | StreamRefused> {
  return Stream.fromEffect(open).pipe(
    Stream.flatMap((response) => {
      const body = response.body;
      if (!response.ok || !body) return Stream.fail(new StreamRefused({ status: response.status }));
      return Stream.fromReadableStream({
        evaluate: () => body,
        onError: () => new Error("Stream closed"),
      });
    }),
    Stream.timeoutOrElse({ duration: ms, orElse: () => Stream.fail(new Silent()) }),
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
          const frame = schema.safeParse(JSON.parse(json));
          return [[], frame.success ? [frame.data] : []];
        } catch {
          return [[], []];
        }
      },
    ),
  );
}

const part = z.object({ type: field, text: field });
const contentSchema = z.union([z.string(), part, z.array(z.union([z.string(), part]).catch(""))]);
export function contentText(content: unknown): string {
  const value = contentSchema.safeParse(content).data;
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

const time = z.union([z.number(), z.string()]).optional().catch(undefined);
const rawSession = z.object({
  id: z.union([z.string(), z.number()]).optional().catch(undefined),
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
export type RawSession = z.infer<typeof rawSession>;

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

const tool = z.object({ name: field, arguments: field });
const rawMessage = z.object({
  id: z.number().optional().catch(undefined),
  timestamp: time,
  role: field,
  content: z.unknown().optional(),
  tool_name: field,
  tool_calls: z
    .array(tool.extend({ function: tool.optional().catch(undefined) }).catch({}))
    .optional()
    .catch(undefined),
});
export type RawMessage = z.infer<typeof rawMessage>;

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

const read = Effect.fnUntraced(function* <A>(ready: Ready, path: string, schema: z.ZodType<A>) {
  const response = yield* request(ready.root + path, { headers: authHeaders(ready.key) });
  if (!response.ok) return yield* Effect.fail(new Error(yield* readError(response)));
  return yield* answer(response, schema);
});

const messages = z.object({ data: z.array(rawMessage.catch({})).nullish() });
const sessions = z.object({ data: z.array(rawSession.catch({})).nullish() });

/** Oldest first: the whole session, or (`latest`) its last messages. */
export function rawMessages(ready: Ready, sessionId: string, latest?: number) {
  const page = latest ? `order=latest&limit=${latest}` : "order=oldest&limit=500";
  return read(
    ready,
    `/api/sessions/${encodeURIComponent(sessionId)}/messages?${page}`,
    messages,
  ).pipe(
    Effect.timeout(10_000),
    Effect.map((body) => body.data ?? []),
  );
}

export const sessionMessages = (ready: Ready, sessionId: string, latest?: number) =>
  rawMessages(ready, sessionId, latest).pipe(Effect.map((rows) => rows.map(toMessage)));

export function listSessions(ready: Ready, limit: number, source?: string) {
  return read(
    ready,
    `/api/sessions?${source ? `source=${source}&` : ""}limit=${limit}`,
    sessions,
  ).pipe(
    Effect.timeout(10_000),
    Effect.map((body) => body.data ?? []),
  );
}

const health = z.object({
  platforms: z.record(z.string(), z.object({ state: field }).catch({})).nullish(),
});
export const connectedPlatforms = Effect.fnUntraced(function* (ready: Ready) {
  const response = yield* request(ready.root + "/health/detailed", {
    headers: authHeaders(ready.key),
  });
  if (!response.ok) return [];
  const body = yield* answer(response, health);
  return Object.entries(body.platforms ?? {})
    .filter(([, p]) => p.state === "connected")
    .map(([name]) => name);
}, Effect.timeout(PROBE_TIMEOUT_MS));

export const sessionAnswer = z.object({ session: rawSession.nullish() });
export const sessionOf = Effect.fnUntraced(function* (ready: Ready, sessionId: string) {
  const response = yield* request(`${ready.root}/api/sessions/${encodeURIComponent(sessionId)}`, {
    headers: authHeaders(ready.key),
  });
  if (response.status === 404) return null;
  if (!response.ok) return yield* Effect.fail(new Error(yield* readError(response)));
  return (yield* answer(response, sessionAnswer)).session ?? null;
}, Effect.timeout(PROBE_TIMEOUT_MS));

/** What follows the last message of yours: the reply to it, so far. */
export function lastReply(messages: ChatSessionMessage[]): ChatSessionMessage[] {
  const last = messages.findLastIndex((m) => m.role === "user");
  return messages.slice(last + 1).filter((m) => m.role !== "system");
}
