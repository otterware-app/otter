import * as Semaphore from "effect/Semaphore";
import { backendCache, captureBackend } from "../runtime/cache.ts";
import { attempt } from "../runtime/effects.ts";
import { logger } from "../runtime/logger.ts";
import { platform, type Platform } from "../runtime/platform.ts";
import { runCommit } from "../runtime/writes.ts";
import { RelayError } from "./errors.ts";
import { request } from "./relay-transport.ts";

const PENDING = "otter-pending-sign-outs";
const writes = backendCache(() => Semaphore.makeUnsafe(1));

async function pending(host: Platform): Promise<string[]> {
  const tokens: unknown = JSON.parse((await host.secrets.get(PENDING)) ?? "[]");
  return Array.isArray(tokens) ? tokens.filter((token) => typeof token === "string" && token) : [];
}

function update(host: Platform, change: (tokens: Set<string>) => void) {
  return runCommit(
    Semaphore.withPermit(
      writes(),
      attempt(async () => {
        const tokens = new Set(await pending(host));
        change(tokens);
        if (tokens.size) await host.secrets.set(PENDING, JSON.stringify([...tokens]));
        else await host.secrets.delete(PENDING);
      }),
    ),
  );
}

// A 401 means the old session has already ended. Only outages need another attempt.
function retryIfUnreachable(error: unknown) {
  if (!(error instanceof RelayError) || !error.status || error.status >= 500) throw error;
}

async function end(host: Platform, token: string, current: () => boolean) {
  await request("DELETE", "/v1/push/device", { token }, host).catch(retryIfUnreachable);
  if (!current()) return;
  await request("POST", "/v1/auth/sign-out", { token, body: {} }, host).catch(retryIfUnreachable);
}

export async function endPhoneSession(token: string): Promise<void> {
  const host = platform();
  const current = captureBackend();
  try {
    await end(host, token, current);
  } catch (error) {
    if (!current()) return;
    logger.failure(
      "otter-account",
      "Couldn't end the relay session; retrying at next start",
      error,
    );
    await update(host, (tokens) => tokens.add(token));
  }
}

export async function retryPhoneSignOuts(): Promise<void> {
  const host = platform();
  const current = captureBackend();
  try {
    const ended = new Set<string>();
    for (const token of await pending(host)) {
      if (!current()) return;
      try {
        await end(host, token, current);
        ended.add(token);
      } catch {
        // Leave this token pending without delaying the others.
      }
    }
    if (current() && ended.size)
      await update(host, (tokens) => {
        for (const token of ended) tokens.delete(token);
      });
  } catch (error) {
    if (current())
      logger.failure("otter-account", "Couldn't end sessions signed out offline", error);
  }
}
