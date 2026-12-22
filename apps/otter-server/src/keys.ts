import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
export const derivedKey = Effect.fnUntraced(function* (
  secret: string,
  info: string,
): Effect.fn.Return<Uint8Array, Error> {
  const material = yield* attempt(() =>
    crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveBits"]),
  );
  const bits = yield* attempt(() =>
    crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new Uint8Array(),
        info: new TextEncoder().encode(info),
      },
      material,
      256,
    ),
  );
  return new Uint8Array(bits);
});
