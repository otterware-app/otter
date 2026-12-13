import type { AgentOperations } from "@otter/contracts/agent-operations";
import * as Effect from "effect/Effect";
import { attempt, evaluate, type Operations } from "../../runtime/effects.ts";

export type AgentHandlers = Partial<Operations<AgentOperations>>;

export const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export function required(value: unknown, message: string) {
  const result = text(value);
  if (!result) throw new Error(message);
  return result;
}

export const providerOf = (request: { provider: string }) =>
  required(request?.provider, "Choose an agent.");
export const sessionIdOf = (request: { sessionId: string }) =>
  required(request?.sessionId, "A session id is required.");

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Structured clone preserves holes, which Array.every silently skips.
export function everyItem(value: unknown, valid: (item: unknown) => boolean) {
  if (!Array.isArray(value)) return false;
  for (const item of value) if (!valid(item)) return false;
  return true;
}

export const command = (run: () => Promise<void>) => Effect.as(attempt(run), { ok: true });
export const signal = (run: () => void) => Effect.as(evaluate(run), { ok: true });
