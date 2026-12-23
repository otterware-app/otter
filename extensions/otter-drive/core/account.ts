import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import { ProviderSignedOut } from "@otter/contracts/failures";
import { cacheFor, releaseCache, current, type DriveCache } from "./cache.ts";
import * as local from "./local.ts";
import * as Effect from "effect/Effect";
import {
  Secrets,
  broadcast,
  getOtterUser,
  relayRequest,
  serviceSession,
} from "@otter/core/extension-kit";
import { API_VERSION } from "@otter/contracts/drive";

export const API = `/api/${API_VERSION}`;

const SECRET = "otter-drive";

/**
 * `user`: the Otter account's id, what the lists kept on disk are filed under. `hidden`: drives
 * turned off on this device (their ids, or "shared" for Shared with me).
 */
export type Session = { cache: DriveCache; token: string; user: string; hidden?: string[] };

export const SHARED = "shared";

/** The drives turned off here: kept apart from the session, which changes. */
export const HIDDEN = "otter-drive-hidden";

const decodeHidden = S.decodeUnknownEffect(S.fromJsonString(readableItems(S.String)));
export const readHidden: Effect.Effect<string[]> = Effect.gen(function* () {
  const secrets = yield* Secrets;
  const value = yield* secrets.get(HIDDEN);
  return value ? yield* decodeHidden(value) : [];
}).pipe(Effect.orElseSucceed(() => []));

export const SIGN_IN = "Sign in to Otter to use Otter Drive.";
export const signedOut = Effect.suspend(() =>
  Effect.fail(new ProviderSignedOut({ message: SIGN_IN })),
);

export const credentials = serviceSession({
  key: SECRET,
  signInMessage: SIGN_IN,
  user: getOtterUser,
  exchange: () => relayRequest("POST", "/v1/drive/session"),
});

export const signedIn = Effect.gen(function* () {
  const { token, user } = yield* credentials.get();
  const hidden = yield* readHidden;
  if (getOtterUser()?.id !== user) return yield* signedOut;
  return { token, user, hidden, cache: cacheFor(user) } satisfies Session;
});

/** Drive is there while you're signed in to Otter. */
export const driveStatus = () =>
  Effect.map(readHidden, (hidden) => ({ connected: getOtterUser() !== null, hidden }));

export const assertCurrent = (auth: Session) =>
  Effect.suspend(() => (current(auth.cache) ? Effect.void : signedOut));

export const accountChanged = Effect.gen(function* () {
  if (!(yield* credentials.clearIfChanged)) return;
  releaseCache();
  yield* local.forgetAll;
  broadcast("otterDrive:account", null);
});
