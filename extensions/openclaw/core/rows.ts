import * as Predicate from "effect/Predicate";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { recordKey } from "@otter/contracts/formats";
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

/**
 * A message you sent. OpenClaw also writes what wakes the agent as the user's (a hook's
 * failure, a finished command); those are the gateway's, not yours.
 */
export const isYours = (row: Record<string, unknown>) =>
  row.role === "user" &&
  (row.provenance as { kind?: unknown } | undefined)?.kind !== "internal_system";

export const stringOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export const nonEmptyStringOf = (value: unknown): string | undefined =>
  isNonEmptyString(value) ? value : undefined;
