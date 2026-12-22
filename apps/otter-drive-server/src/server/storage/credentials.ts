import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
/**
 * Bucket credentials at rest: AES-256-GCM under a key derived (HKDF) from
 * `STORAGE_CREDENTIALS_KEY`, or from `BETTER_AUTH_SECRET` when that isn't
 * set, so no new secret is needed to deploy. The backend's id is the
 * additional data: a ciphertext copied onto another row won't decrypt.
 */
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";

const readCredentials = S.decodeUnknownSync(S.Record(recordKey, S.String));

const encoder = new TextEncoder();
const VERSION = "v1";

interface CredentialsEnv {
  STORAGE_CREDENTIALS_KEY?: string;
  BETTER_AUTH_SECRET: string;
}

const key = Effect.fnUntraced(function* (env: CredentialsEnv): Effect.fn.Return<CryptoKey, Error> {
  const material = yield* attempt(() =>
    crypto.subtle.importKey(
      "raw",
      encoder.encode(env.STORAGE_CREDENTIALS_KEY || env.BETTER_AUTH_SECRET),
      "HKDF",
      false,
      ["deriveKey"],
    ),
  );
  return yield* attempt(() =>
    crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: encoder.encode("otterdrive"),
        info: encoder.encode("storage-credentials-v1"),
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
  );
});

export function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export const sealCredentials = Effect.fnUntraced(function* (
  env: CredentialsEnv,
  backendId: string,
  credentials: Record<string, string>,
): Effect.fn.Return<string, Error> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const signKey = yield* key(env);
  const sealed = yield* attempt(() =>
    crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(backendId) },
      signKey,
      encoder.encode(JSON.stringify(credentials)),
    ),
  );
  return `${VERSION}.${toBase64(iv)}.${toBase64(sealed)}`;
});

export const openCredentials = Effect.fnUntraced(function* (
  env: CredentialsEnv,
  backendId: string,
  ciphertext: string,
): Effect.fn.Return<Record<string, string>, Error> {
  const [version, iv, sealed] = ciphertext.split(".");
  if (version !== VERSION || !iv || !sealed)
    return yield* Effect.fail(new Error("Unknown storage credentials format."));
  const signKey = yield* key(env);
  const plain = yield* attempt(() =>
    crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: fromBase64(iv),
        additionalData: encoder.encode(backendId),
      },
      signKey,
      fromBase64(sealed),
    ),
  );
  return yield* evaluate(() => readCredentials(JSON.parse(new TextDecoder().decode(plain))));
});
