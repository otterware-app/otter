import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { base64url } from "jose";

import { derivedKey } from "./keys.ts";
import type { Env } from "./env.ts";

export const notificationUrl = (env: Env, email: string) =>
  `${env.BETTER_AUTH_URL}/push/calendar/${encodeURIComponent(email)}`;

const pushKey = Effect.fnUntraced(function* (env: Env) {
  const secretKey = yield* derivedKey(env.BETTER_AUTH_SECRET, "otter calendar push");
  return yield* attempt(() =>
    crypto.subtle.importKey("raw", secretKey, { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
      "verify",
    ]),
  );
});

/**
 * The secret a mailbox's calendar watches hand Google (a channel's token) or Graph (a
 * subscription's clientState), which they send back with each notification: an HMAC of the
 * provider and address (43 characters; Google allows 256, Graph 128), so one provider's
 * can't pass for the other's.
 */
export type CalendarProvider = "gmail" | "outlook";

const signed = (provider: CalendarProvider, email: string) =>
  new TextEncoder().encode(`${provider}:${email.toLowerCase()}`);

export const calendarToken = Effect.fnUntraced(function* (
  env: Env,
  provider: CalendarProvider,
  email: string,
): Effect.fn.Return<string, Error> {
  const data = signed(provider, email);
  const secretKey = yield* pushKey(env);
  return base64url.encode(
    new Uint8Array(yield* attempt(() => crypto.subtle.sign("HMAC", secretKey, data))),
  );
});

export const checkCalendarToken = Effect.fnUntraced(function* (
  env: Env,
  provider: CalendarProvider,
  email: string,
  token: string,
) {
  let signature: Uint8Array;
  try {
    signature = base64url.decode(token);
  } catch {
    return false;
  }
  const data = signed(provider, email);
  const secretKey = yield* pushKey(env);
  return yield* attempt(() => crypto.subtle.verify("HMAC", secretKey, signature, data));
});
