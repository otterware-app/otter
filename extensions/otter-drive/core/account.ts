import { cacheFor, releaseCache, current, type DriveCache } from "./cache.ts";
import * as local from "./local.ts";
import * as Effect from "effect/Effect";
import {
  broadcast,
  getOtterUser,
  platform,
  relayRequest,
  serviceSession,
} from "@otter/core/extension-kit";
import { API_VERSION } from "@otter/contracts/drive";
import type { DriveSessionResponse } from "@otter/contracts/relay";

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

export async function readHidden(): Promise<string[]> {
  try {
    const value: unknown = JSON.parse((await platform().secrets.get(HIDDEN)) ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export const SIGN_IN = "Sign in to Otter to use Otter Drive.";

export const credentials = serviceSession({
  key: SECRET,
  signInMessage: SIGN_IN,
  user: getOtterUser,
  exchange: () => relayRequest<DriveSessionResponse>("POST", "/v1/drive/session"),
});

export async function signedIn(): Promise<Session> {
  const { token, user } = await Effect.runPromise(credentials.get());
  const hidden = await readHidden();
  if (getOtterUser()?.id !== user) throw new Error(SIGN_IN);
  return { token, user, hidden, cache: cacheFor(user) };
}

/** Drive is there while you're signed in to Otter. */
export async function driveStatus(): Promise<{ connected: boolean; hidden: string[] }> {
  return { connected: getOtterUser() !== null, hidden: await readHidden() };
}

export function assertCurrent(auth: Session) {
  if (!current(auth.cache)) throw new Error(SIGN_IN);
}

export async function accountChanged() {
  if (!(await Effect.runPromise(credentials.clearIfChanged))) return;
  releaseCache();
  await local.forgetAll();
  broadcast("otterDrive:account", null);
}
