import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import type { Platform } from "@otter/runtime/platform";

import { native } from "./native.ts";
import { imapSecret } from "./imap-secret.ts";

const readUser = S.decodeUnknownSync(
  S.fromJsonString(
    S.StructWithRest(
      S.Struct({
        id: S.String,
        email: S.String,
        name: S.optional(S.NullOr(S.String)),
        picture: S.optional(S.NullOr(S.String)),
      }),
      [S.Record(recordKey, S.Unknown)],
    ),
  ),
);
const base64url = (base64: string) =>
  base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Core's secrets as the app's Keychain items: generic passwords under `service`, named as core names them. */
export function keychainSecrets(service: string): Platform["secrets"] {
  return {
    async get(name) {
      const credential = imapSecret(service, name);
      if (credential) return credential.read();
      const value = await native.keychainGet(service, name);
      const agents = service === "dev.otterware.agents";
      const mail = service === "dev.otterware.mail";
      if ((!agents && !mail) || !value || value.startsWith("{")) return value;

      if (name === "otter-session") {
        const savedUser = agents
          ? native.existingAgentSettings().user
          : native.existingMailSettings()["otter:user"];
        if (savedUser) {
          try {
            const user = readUser(savedUser);
            const session = JSON.stringify({
              token: value,
              user: {
                ...user,
                name: user.name ?? null,
                picture: user.picture ?? null,
              },
            });
            await native.keychainSet(service, name, session);
            return session;
          } catch {
            // Core can recover the user from the relay using the original token.
          }
        }
        return value;
      }

      if (!agents) return value;

      // Read the Swift install's OpenClaw pairing in the format the shared client uses.
      const match = /^(agent:.+):device-(key|token)$/.exec(name);
      if (!match) return value;
      if (match[2] === "key") {
        const publicKey = native.ed25519PublicKey(value);
        return publicKey
          ? JSON.stringify({
              kty: "OKP",
              crv: "Ed25519",
              x: base64url(publicKey),
              d: base64url(value),
            })
          : null;
      }
      const scopes = await native.keychainGet(service, `${match[1]}:device-scopes`);
      return JSON.stringify({ token: value, scopes: scopes?.split(",").filter(Boolean) ?? [] });
    },
    set: (name, value) =>
      imapSecret(service, name)?.write(value) ?? native.keychainSet(service, name, value),
    delete: (name) => imapSecret(service, name)?.remove() ?? native.keychainDelete(service, name),
  };
}
