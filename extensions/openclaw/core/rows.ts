import * as Predicate from "effect/Predicate";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { recordKey } from "@otter/contracts/formats";
import type { ChatSender } from "@otter/contracts/chats";
import { readableItems } from "@otter/shared/schema";

export const rowSchema = S.Record(recordKey, S.Unknown);
// History and event payloads are already JSON. Only dictionaries with a prototype
// setter key need the record decoder to copy and filter their keys.
const gatewayRow = S.Union([
  S.declare(
    (value): value is Record<string, unknown> =>
      Predicate.isObject(value) && !Object.hasOwn(value, "__proto__"),
  ),
  rowSchema,
]);
export const decodeRow = S.decodeUnknownOption(gatewayRow);
export const strings = S.mutable(S.Array(S.String)).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some([]))),
  S.withDecodingDefaultType(Effect.sync(() => [])),
);
export const optionalString = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
export const optionalBoolean = S.optional(S.Boolean).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
export const optionalNumber = S.optional(S.Finite).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
export const nullableString = S.optional(S.NullOr(S.String)).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
export const rowList = readableItems(gatewayRow);
export const historySchema = S.Struct({
  sessionId: optionalString,
  messages: S.optional(S.NullOr(rowList)),
  olderCursor: optionalString,
  windowReset: optionalBoolean,
  sessionInfo: S.optional(
    S.StructWithRest(
      S.Struct({
        activeRunIds: S.optional(readableItems(S.String)).pipe(
          S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
        ),
        hasActiveRun: optionalBoolean,
      }),
      [rowSchema],
    ),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
});
export const sessionsSchema = S.Struct({
  sessions: rowList.pipe(
    S.catchDecoding(() => Effect.succeed(Option.some([]))),
    S.withDecodingDefaultType(Effect.sync(() => [])),
  ),
});
const eventSchema = S.Struct({
  event: S.String,
  payload: S.optional(gatewayRow).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
});
export const decodeEvent = S.decodeUnknownOption(eventSchema);
export type GatewayEvent = typeof eventSchema.Type;

export function sendKeyOf(row: Record<string, unknown>): string | undefined {
  const meta = row.__openclaw as
    | { idempotencyKey?: unknown; transport?: { channel?: unknown; messageId?: unknown } }
    | undefined;
  // Sent through the Otter channel, it's kept under the channel's own key; the send's is its message id.
  if (row.role === "user" && meta?.transport?.channel === "otter") {
    const id = meta.transport.messageId;
    return typeof id === "string" ? id : undefined;
  }
  const key = meta?.idempotencyKey ?? row.idempotencyKey;
  return typeof key === "string" ? key.replace(/:user$/, "") : undefined;
}

export const ownValue = <T>(table: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

export const TOOL_CALL_PART_TYPES = new Set(["toolCall", "tool_call", "toolUse", "tool_use"]);

export const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const provenanceSchema = S.Struct({
  kind: optionalString,
  sourceTool: optionalString,
  sourceSessionKey: optionalString,
});
const decodeProvenance = S.decodeUnknownOption(provenanceSchema);
const provenanceOf = (row: Record<string, unknown>) =>
  Option.getOrUndefined(decodeProvenance(row.provenance));

/**
 * A message you sent. OpenClaw also writes what wakes the agent as the user's (a hook's failure,
 * a finished command, another session's message); those are the gateway's, not yours.
 */
export const isYours = (row: Record<string, unknown>) => {
  const kind = provenanceOf(row)?.kind;
  return row.role === "user" && kind !== "internal_system" && kind !== "inter_session";
};

/** The scheduled task a session belongs to, which only the scheduler makes. */
export const cronJobOf = (sessionKey: string | undefined): string | undefined =>
  /^agent:[^:]+:cron:([^:]+)(?::run:[^:]+)?$/.exec(sessionKey ?? "")?.[1];

/** The tools that send another session what its agent answers. The rest is the gateway's own traffic. */
const SENDING_TOOLS = new Set(["sessions_send", "sessions_spawn", "sessions_create"]);

const decodeSenderSession = S.decodeUnknownOption(S.Struct({ label: optionalString }));

/** What the gateway calls a scheduled task it can't name any more. */
const UNNAMED_TASK = "Automation";

/** A scheduled task's prompt in the session it runs in, which the gateway shows as sent by the task. */
export const isTaskPrompt = (row: Record<string, unknown>) => {
  const provenance = provenanceOf(row);
  return (
    row.role === "assistant" &&
    provenance?.kind === "internal_system" &&
    provenance.sourceTool === "cron"
  );
};

/** Who sent a row the agent was sent by neither you nor itself, as the gateway recorded it. */
export function senderOf(row: Record<string, unknown>): ChatSender | undefined {
  const provenance = provenanceOf(row);
  if (!provenance || (row.role !== "user" && row.role !== "assistant")) return undefined;
  const { kind, sourceTool = "", sourceSessionKey } = provenance;
  const isTask = isTaskPrompt(row);
  if (!isTask && (kind !== "inter_session" || !SENDING_TOOLS.has(sourceTool))) return undefined;
  const label = Option.getOrUndefined(decodeSenderSession(row.senderSession))?.label;
  if (isTask || cronJobOf(sourceSessionKey))
    return { scheduled: true, ...(label && label !== UNNAMED_TASK && { name: label }) };
  return sourceSessionKey ? { sessionId: sourceSessionKey } : {};
}

const decodeSteer = S.decodeUnknownOption(S.Struct({ steerTargetRunId: optionalString }));

/** The run a message joined while it was going, rather than starting one. */
export const steeredRun = (row: Record<string, unknown>) =>
  Option.getOrUndefined(decodeSteer(row.__openclaw))?.steerTargetRunId;

/** Starts a run nobody here asked for: another session's message, or a scheduled task's prompt. */
export const isRequest = (row: Record<string, unknown>) =>
  senderOf(row) !== undefined && steeredRun(row) === undefined;

export const stringOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export const nonEmptyStringOf = (value: unknown): string | undefined =>
  isNonEmptyString(value) ? value : undefined;
