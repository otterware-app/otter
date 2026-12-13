import * as Semaphore from "effect/Semaphore";
import { backendCache, captureBackend } from "../runtime/cache.ts";
import { attempt } from "../runtime/effects.ts";
import { runCommit } from "../runtime/writes.ts";
import { setState, state } from "./account-store.ts";
import { observers } from "./observers.ts";
import { request } from "./relay-transport.ts";
import { endPhoneSession, retryPhoneSignOuts } from "./phone-sign-out.ts";
import { SignInCancelledError } from "./google.ts";
import { OTTER_SIGNED_OUT_MESSAGE, RelayError } from "./errors.ts";
import { createAuthClient } from "better-auth/client";

import type { OtterDevice } from "@otter/contracts";
import type { MeResponse, RelayUser } from "@otter/contracts/relay";

import { logger } from "../runtime/logger.ts";
import { platform } from "../runtime/platform.ts";

export const SESSION_SECRET = "otter-session";

export { OTTER_SIGNED_OUT_MESSAGE, RelayError } from "./errors.ts";

type Session = {
  token: string | null;
  user: RelayUser;
  /** What the relay's `/v1/me` last said the account sets: lab overrides and entitlements. */
  flags?: Record<string, boolean | string>;
  entitlements?: string[];
};

type PrepareAccount = (user: string | null, discard?: boolean) => Promise<void>;
const sessions = backendCache(() => ({
  current: null as Session | null,
  // Expiry and explicit sign-out may race for the same login.
  login: Symbol(),
  attempt: Symbol(),
  prepare: undefined as PrepareAccount | undefined,
  writes: Semaphore.makeUnsafe(1),
  entitlements: { from: undefined as string[] | undefined, set: new Set<string>() },
}));
function beginSignIn() {
  const started = Symbol();
  sessions().attempt = started;
  return started;
}
const writeSession = (work: () => Promise<void>) =>
  runCommit(Semaphore.withPermit(sessions().writes, attempt(work)));
const account = observers("session");
const flags = observers("flags");
const drive = observers("drive");

export const onOtterAccountChange = account.subscribe;
export const onOtterAccountFlagsChange = flags.subscribe;
export const onDriveChange = drive.subscribe;
export const driveChanged = drive.notify;

export function getOtterAccountFlags(): {
  flags: Record<string, boolean | string>;
  entitlements: ReadonlySet<string>;
} {
  const identity = sessions();
  const from = identity.current?.entitlements;
  if (identity.entitlements.from !== from) identity.entitlements = { from, set: new Set(from) };
  return { flags: identity.current?.flags ?? {}, entitlements: identity.entitlements.set };
}

const fromMe = ({ user, flags, entitlements }: MeResponse) => ({ user, flags, entitlements });

/** Keeps what `/v1/me` answered for the signed-in account's flags and entitlements. */
export async function followMe(me: MeResponse): Promise<void> {
  const current = sessions().current;
  if (!current || current.user.id !== me.user.id) return;
  if (
    JSON.stringify([current.flags, current.entitlements]) ===
    JSON.stringify([me.flags, me.entitlements])
  )
    return;
  await writeSession(async () => {
    const identity = sessions();
    if (identity.current?.user !== current.user) return;
    const updated = { ...current, flags: me.flags, entitlements: me.entitlements };
    if (!usesCookie()) await platform().secrets.set(SESSION_SECRET, JSON.stringify(updated));
    identity.current = updated;
    flags.notify();
  });
}

/** Asks the relay what it sets for the account now. */
export async function refreshOtterAccount(): Promise<MeResponse> {
  const me = await relayRequest<MeResponse>("GET", "/v1/me");
  await followMe(me);
  return me;
}

const usesCookie = () => platform().relaySession === "cookie";

// Record expiry before notifying listeners. Keychain deletion can fail while iOS is locked.
function markSessionEnded() {
  if (!usesCookie() && !state("session-ended")) setState("session-ended", true);
}

async function persist(session: Session | null) {
  if (usesCookie()) return;
  if (session) {
    await platform().secrets.set(SESSION_SECRET, JSON.stringify(session));
  } else {
    markSessionEnded();
    try {
      await platform().secrets.delete(SESSION_SECRET);
    } catch (error) {
      logger.failure("otter-account", "Couldn't remove the ended session", error);
      return;
    }
  }
  if (state("session-ended")) setState("session-ended", false);
}

function setSession(next: Session | null, expected: symbol, end?: "expired" | "sign-out") {
  const identity = sessions();
  return writeSession(async () => {
    if (identity !== sessions() || expected !== (next ? identity.attempt : identity.login)) {
      if (next) throw new Error("The Otter account changed.");
      return;
    }
    const previous = identity.current;
    if (next) {
      if (!next.user?.id) throw new RelayError(0, "The relay didn't return a session.");
      // Don't discard a local copy for a login the keychain couldn't save.
      await persist(next);
      if (expected !== identity.attempt) {
        await persist(previous);
        throw new SignInCancelledError();
      }
    }
    if (!next) markSessionEnded();
    if (!next && end !== "expired") identity.login = Symbol();
    const detached = previous && previous.user.id !== next?.user.id;
    if (detached) identity.current = null;
    const prepared = identity.prepare?.(next?.user.id ?? null, end === "sign-out");
    if (detached || end === "sign-out") account.notify();
    await prepared;
    if (!next) return persist(null);
    identity.login = Symbol();
    identity.current = next;
    account.notify();
  });
}

export function forgetSession() {
  const identity = sessions();
  identity.attempt = Symbol();
  identity.login = Symbol();
  identity.current = null;
  identity.prepare = undefined;
  identity.entitlements = { from: undefined, set: new Set() };
}

async function savedSession(): Promise<Session | null> {
  if (usesCookie()) return { token: null, ...fromMe(await request<MeResponse>("GET", "/v1/me")) };
  if (state("session-ended")) {
    await persist(null);
    return null;
  }
  const saved = await platform().secrets.get(SESSION_SECRET);
  if (!saved) return null;
  if (platform().kind !== "mobile" || saved.startsWith("{")) return JSON.parse(saved) as Session;
  // Swift Otter Agents stored only the bearer token. Look up its account before rewriting it.
  try {
    const me = await request<MeResponse>("GET", "/v1/me", { token: saved });
    const next = { token: saved, ...fromMe(me) };
    await platform().secrets.set(SESSION_SECRET, JSON.stringify(next));
    return next;
  } catch (error) {
    if (error instanceof RelayError && error.status === 401) await persist(null);
    return null;
  }
}

export async function loadOtterAccount(prepare?: PrepareAccount): Promise<void> {
  const identity = sessions();
  beginSignIn();
  identity.prepare = prepare;
  const saved = await savedSession().catch(() => null);
  const next = saved?.user?.id ? saved : null;
  await prepare?.(next?.user.id ?? null);
  identity.login = Symbol();
  identity.current = next;
  if (platform().kind === "mobile") void retryPhoneSignOuts();
}

export function getOtterUser(): RelayUser | null {
  return sessions().current?.user ?? null;
}

export function getSessionToken(): string | null {
  return sessions().current?.token ?? null;
}

export async function relayRequest<T = null>(
  method: string,
  route: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const { current, login } = sessions();
  if (!current) throw new RelayError(401, OTTER_SIGNED_OUT_MESSAGE);
  const active = captureBackend();
  try {
    const value = await request<T>(method, route, { body, token: current.token, signal });
    if (!active() || sessions().current?.user !== current.user)
      throw new Error("The Otter account changed.");
    return value;
  } catch (err) {
    if (
      !signal?.aborted &&
      active() &&
      err instanceof RelayError &&
      err.status === 401 &&
      sessions().current?.user === current.user
    ) {
      logger.warn("otter-account", "The relay ended this session; signing out");
      await setSession(null, login, "expired");
    }
    throw err;
  }
}

function createClient(token: string | null) {
  const { relayUrl, deviceName, appVersion } = platform();
  return createAuthClient({
    baseURL: relayUrl,
    basePath: "/v1/auth",
    fetchOptions: {
      credentials: usesCookie() ? "include" : "omit",
      auth: { type: "Bearer", token: () => token ?? undefined },
      ...(deviceName
        ? {
            headers: {
              "User-Agent": `Otter Mail/${appVersion} (${encodeURIComponent(deviceName)})`,
            },
          }
        : {}),
    },
  });
}

const clients = backendCache(() => new WeakMap<RelayUser, ReturnType<typeof createClient>>());
function auth() {
  const session = sessions().current;
  if (!session) return createClient(null);
  const cached = clients().get(session.user);
  if (cached) return cached;
  const client = createClient(session.token);
  clients().set(session.user, client);
  return client;
}

async function unwrap<T>(
  call: Promise<
    { data: T; error: null } | { data: null; error: { status: number; message?: string } }
  >,
  attempt?: symbol,
): Promise<T> {
  const active = captureBackend();
  const { current, login } = sessions();
  const previous = current?.user;
  const { data, error } = await call;
  if (attempt && attempt !== sessions().attempt) throw new SignInCancelledError();
  if (!active() || previous !== sessions().current?.user)
    throw new Error("The Otter account changed.");
  if (error) {
    if (!attempt && error.status === 401 && previous && previous === sessions().current?.user)
      await setSession(null, login, "expired");
    throw new RelayError(error.status, error.message || `The relay answered ${error.status}.`);
  }
  return data;
}

function signedIn(): void {
  if (!sessions().current) throw new RelayError(401, OTTER_SIGNED_OUT_MESSAGE);
}

export function cancelSignIn() {
  beginSignIn();
  platform().google.cancelSignIn();
}

export async function signIn(authorize: () => Promise<string>): Promise<RelayUser> {
  const started = beginSignIn();
  const idToken = await authorize();
  if (started !== sessions().attempt) throw new SignInCancelledError();
  let token: string | null = null;
  const data = await unwrap(
    auth().signIn.social(
      { provider: "google", idToken: { token: idToken } },
      { onSuccess: (ctx) => void (token = ctx.response.headers.get("set-auth-token")) },
    ),
    started,
  );
  if (!data || !("user" in data) || (!token && !usesCookie())) {
    throw new RelayError(0, "The relay didn't return a session.");
  }
  const { user } = data;
  const relayUser: RelayUser = {
    id: user.id,
    email: user.email,
    name: user.name || null,
    picture: user.image ?? null,
  };
  await setSession({ token, user: relayUser }, started);
  logger.info("otter-account", "Signed in");
  return relayUser;
}

export async function signInWithSession(token: string): Promise<RelayUser> {
  const started = beginSignIn();
  const me = await request<MeResponse>("GET", "/v1/me", { token });
  await setSession({ token, ...fromMe(me) }, started);
  return me.user;
}

export async function clearOtterSession(): Promise<void> {
  beginSignIn();
  await setSession(null, sessions().login);
}

export async function signInRedirect(callbackURL: string): Promise<string> {
  const started = beginSignIn();
  const data = await unwrap(
    auth().signIn.social({ provider: "google", callbackURL, disableRedirect: true }),
    started,
  );
  if (!data || !("url" in data) || !data.url) throw new RelayError(0, "No sign-in URL.");
  return data.url;
}

export function signOut(): Promise<void> {
  beginSignIn();
  const current = sessions().current;
  const started = sessions().login;
  if (!current) return setSession(null, started, "sign-out");
  return runCommit(
    attempt(async () => {
      try {
        if (platform().kind === "mobile" && current.token) await endPhoneSession(current.token);
        else await auth().signOut();
      } catch (error) {
        logger.failure("otter-account", "Couldn't end the relay session", error);
      } finally {
        await setSession(null, started, "sign-out");
      }
    }),
  );
}

function deviceName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const mac = /^Otter Mail\/\S+ \((.+)\)$/.exec(ua)?.[1];
  if (mac) {
    try {
      return decodeURIComponent(mac);
    } catch {
      return mac;
    }
  }
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : null;
  return browser ? `${browser} (web)` : "Unknown device";
}

export async function listDevices(): Promise<OtterDevice[]> {
  signedIn();
  const [sessions, current] = await Promise.all([
    unwrap(auth().listSessions()),
    unwrap(auth().getSession()),
  ]);
  return (sessions ?? [])
    .map((s) => ({
      token: s.token,
      name: deviceName(s.userAgent),
      current: s.id === current?.session.id,
      lastActiveAt: new Date(s.updatedAt).getTime(),
    }))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.lastActiveAt - a.lastActiveAt);
}

export async function signOutDevice(token: string): Promise<void> {
  signedIn();
  await unwrap(auth().revokeSession({ token }));
}

export async function deleteOtterAccount(): Promise<void> {
  signedIn();
  beginSignIn();
  const started = sessions().login;
  await unwrap(auth().deleteUser({}));
  await setSession(null, started, "sign-out");
}
