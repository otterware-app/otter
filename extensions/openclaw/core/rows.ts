import { z } from "zod";
export const rowSchema = z.record(z.string(), z.unknown());
export const readableRows = <A>(schema: z.ZodType<A>) =>
  z.array(z.unknown()).transform((rows) =>
    rows.flatMap((row) => {
      const parsed = schema.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    }),
  );
export const rowList = readableRows(rowSchema);
export const historySchema = z.object({
  sessionId: z.string().optional().catch(undefined),
  messages: rowList.nullish(),
  sessionInfo: z
    .looseObject({
      activeRunIds: readableRows(z.string()).optional().catch(undefined),
      hasActiveRun: z.boolean().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});
export const sessionsSchema = z.object({ sessions: rowList.catch([]) });
export const eventSchema = z.object({
  event: z.string(),
  payload: rowSchema.optional().catch(undefined),
});
export type GatewayEvent = z.infer<typeof eventSchema>;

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
