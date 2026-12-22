/**
 * What a user brings and this server must use for them (their Enable Banking application's
 * private key), at rest: AES-256-GCM under a key derived (HKDF) from `SECRETS_KEY`. `owner` is
 * the additional data: a sealed key copied to another account's row won't open.
 */

import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";

const encoder = new TextEncoder();
const VERSION = "v1";

const key = Effect.fnUntraced(function* (secret: string | undefined) {
  if (!secret)
    return yield* Effect.fail(new Error("This server can't keep keys yet: it has no SECRETS_KEY."));
  const material = yield* attempt(() =>
    crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]),
  );
  return yield* attempt(() =>
    crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: encoder.encode("otter-accounting"),
        info: encoder.encode("bank-application-v1"),
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
  );
});

const toBase64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(Array.from(new Uint8Array(bytes), (b) => String.fromCharCode(b)).join(""));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export const seal = Effect.fnUntraced(function* (
  secret: string | undefined,
  owner: string,
  text: string,
) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secretKey = yield* key(secret);
  const sealed = yield* attempt(() =>
    crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(owner) },
      secretKey,
      encoder.encode(text),
    ),
  );
  return `${VERSION}.${toBase64(iv)}.${toBase64(sealed)}`;
});

export const open = Effect.fnUntraced(function* (
  secret: string | undefined,
  owner: string,
  sealed: string,
) {
  const [version, iv, body] = sealed.split(".");
  if (version !== VERSION || !iv || !body)
    return yield* Effect.fail(new Error("That key can't be read."));
  const nonce = yield* evaluate(() => fromBase64(iv));
  const secretKey = yield* key(secret);
  const bytes = yield* evaluate(() => fromBase64(body));
  const opened = yield* attempt(() =>
    crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce, additionalData: encoder.encode(owner) },
      secretKey,
      bytes,
    ),
  ).pipe(
    Effect.mapError(
      () => new Error("That key can't be read: bring your Enable Banking application again."),
    ),
  );
  return new TextDecoder().decode(opened);
});
