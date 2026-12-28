import { backendState, captureBackend, currentService } from "../scope.ts";
import { Device, GoogleSignIn, Secrets, deviceInfo } from "../services.ts";
import { forkForBackend } from "../background.ts";
import { sdkFetch } from "../http.ts";
import type { HttpMethod } from "effect/http";
import {
  AccountChanged,
  isSignedOut,
  OperationFailed,
  ProviderSignedOut,
} from "@otter/contracts/failures";
import {
  providerRefusal,
  connectionFailure,
  requestFailure,
} from "../connections/provider-failure.ts";
import { recordKey } from "@otter/contracts/formats";
import { readableItems } from "@otter/shared/schema";
import * as Option from "effect/Option";
import * as G from "effect/SchemaGetter";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import { attempt, evaluate } from "../effects.ts";
import { commit } from "../writes.ts";
import { setState, state } from "./account-store.ts";
import { observers } from "../observers.ts";
import { request } from "./relay-transport.ts";
import { endPhoneSession, retryPhoneSignOuts } from "./phone-sign-out.ts";
import { SignInCancelledError } from "./google.ts";
import { OTTER_SIGNED_OUT_MESSAGE } from "./errors.ts";
import { createAuthClient } from "better-auth/client";

import type { OtterDevice } from "@otter/contracts";
import type { MeResponse, RelayUser } from "@otter/contracts/relay";

import { logger } from "../logger.ts";

export const SESSION_SECRET = "otter-session";

export { OTTER_SIGNED_OUT_MESSAGE } from "./errors.ts";

const profileText = S.NullOr(S.String).pipe(
  S.withDecodingDefault(Effect.succeed(null)),
  S.catchDecoding(() => Effect.succeed(Option.some(null))),
);
const profile = S.StructWithRest(
  S.Struct({
    user: S.StructWithRest(
      S.Struct({
        id: S.NonEmptyString,
        email: S.String,
        name: profileText,
        picture: profileText,
      }),
      [S.Record(recordKey, S.Unknown)],
    ),
    flags: S.optional(
      S.Record(
        recordKey,
        S.NullOr(S.Union([S.Boolean, S.String])).pipe(
          S.catchDecoding(() => Effect.succeed(Option.some(null))),
        ),
      ).pipe(
        S.decodeTo(S.Record(recordKey, S.Union([S.Boolean, S.String])), {
          decode: G.transform((values) =>
            Object.fromEntries(
              Object.entries(values).filter(
                (entry): entry is [string, string | boolean] => entry[1] !== null,
              ),
            ),
          ),
          encode: G.passthroughSubtype(),
        }),
      ),
    ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
    entitlements: S.optional(readableItems(S.String)).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const sessionSchema = S.StructWithRest(
  S.Struct({ token: S.NullOr(S.String), ...profile.schema.fields }),
  profile.records,
);
type Session = Pick<MeResponse, "user" | "flags" | "entitlements"> & { token: string | null };
const meResponse = S.StructWithRest(
  S.Struct({
    ...profile.schema.fields,
    pushTopic: S.String.pipe(
      S.withDecodingDefault(Effect.succeed("")),
      S.catchDecoding(() => Effect.succeed(Option.some(""))),
    ),
    outlook: S.optional(S.Boolean).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
  profile.records,
);
const readMeResponse = S.decodeUnknownEffect(meResponse);

const readMe = (token?: string) =>
  request("GET", "/v1/me", { token }).pipe(Effect.flatMap(readMeResponse));

type PrepareAccount = (user: string | null, discard?: boolean) => Effect.Effect<void, Error>;
const sessions = backendState(() => ({
  current: null as Session | null,
  login: Symbol(),
  attempt: Symbol(),
  prepare: undefined as PrepareAccount | undefined,
  writes: Semaphore.makeUnsafe(1),
  entitlements: { from: undefined as string[] | undefined, set: new Set<string>() },
}));
function beginSignIn() {
  const started = Symbol();
  sessions.current().attempt = started;
  return started;
}
const writeSession = (work: Effect.Effect<void, Error>) =>
  commit(Semaphore.withPermit(sessions.current().writes, work));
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
  const identity = sessions.current();
  const from = identity.current?.entitlements;
  if (identity.entitlements.from !== from) identity.entitlements = { from, set: new Set(from) };
  return { flags: identity.current?.flags ?? {}, entitlements: identity.entitlements.set };
}

const fromMe = ({ user, flags, entitlements }: MeResponse) => ({ user, flags, entitlements });

export const followMe = Effect.fnUntraced(function* (
  me: MeResponse,
): Effect.fn.Return<void, Error> {
  const current = (yield* sessions).current;
  if (!current || current.user.id !== me.user.id) return;
  if (
    JSON.stringify([current.flags, current.entitlements]) ===
    JSON.stringify([me.flags, me.entitlements])
  )
    return;
  yield* writeSession(
    Effect.gen(function* () {
      const identity = yield* sessions;
      if (identity.current?.user !== current.user) return;
      const updated = { ...current, flags: me.flags, entitlements: me.entitlements };
      if (!usesCookie()) yield* (yield* Secrets).set(SESSION_SECRET, JSON.stringify(updated));
      identity.current = updated;
      flags.notify();
    }),
  );
});

export const refreshOtterAccount = Effect.fnUntraced(function* (): Effect.fn.Return<
  MeResponse,
  Error
> {
  const raw = yield* relayRequest("GET", "/v1/me");
  const me = yield* readMeResponse(raw);
  yield* followMe(me);
  return me;
});

const usesCookie = () => deviceInfo().relaySession === "cookie";

// Record expiry before notifying listeners. Keychain deletion can fail while iOS is locked.
const markSessionEnded = Effect.gen(function* () {
  if (!usesCookie() && !(yield* state("session-ended"))) yield* setState("session-ended", true);
});

const persist = Effect.fnUntraced(function* (session: Session | null) {
  if (usesCookie()) return;
  if (session) {
    yield* (yield* Secrets).set(SESSION_SECRET, JSON.stringify(session));
  } else {
    yield* markSessionEnded;
    const outcome = yield* Effect.result((yield* Secrets).delete(SESSION_SECRET));
    if (outcome._tag === "Failure") {
      const error = outcome.failure;
      logger.failure("otter-account", "Couldn't remove the ended session", error);
      return;
    }
  }
  if (yield* state("session-ended")) yield* setState("session-ended", false);
});

function setSession(next: Session | null, expected: symbol, end?: "expired" | "sign-out") {
  const identity = sessions.current();
  return writeSession(
    Effect.gen(function* () {
      if (
        identity !== (yield* sessions) ||
        expected !== (next ? identity.attempt : identity.login)
      ) {
        if (next) return yield* Effect.fail(new AccountChanged());
        return;
      }
      const previous = identity.current;
      if (next) {
        if (!next.user?.id)
          return yield* Effect.fail(
            new OperationFailed({
              message: "The relay didn't return a session.",
              reason: "no_session",
            }),
          );
        // Don't discard a local copy for a login the keychain couldn't save.
        yield* persist(next);
        if (expected !== identity.attempt) {
          yield* persist(previous);
          return yield* Effect.fail(new SignInCancelledError());
        }
      }
      if (!next) yield* markSessionEnded;
      if (!next && end !== "expired") identity.login = Symbol();
      const detached = previous && previous.user.id !== next?.user.id;
      if (detached) identity.current = null;
      const prepare = identity.prepare?.(next?.user.id ?? null, end === "sign-out");
      const prepared = prepare
        ? yield* Effect.forkChild(prepare, { startImmediately: true })
        : undefined;
      if (detached || end === "sign-out") account.notify();
      if (prepared) yield* Fiber.join(prepared);
      if (!next) return yield* persist(null);
      identity.login = Symbol();
      identity.current = next;
      account.notify();
    }),
  );
}

export function forgetSession() {
  const identity = sessions.current();
  identity.attempt = Symbol();
  identity.login = Symbol();
  identity.current = null;
  identity.prepare = undefined;
  identity.entitlements = { from: undefined, set: new Set() };
}
const readSessionData = S.decodeUnknownEffect(sessionSchema);

const savedSession = Effect.fnUntraced(function* (): Effect.fn.Return<Session | null, Error> {
  if (usesCookie()) return { token: null, ...fromMe(yield* readMe()) };
  if (yield* state("session-ended")) {
    yield* persist(null);
    return null;
  }
  const saved = yield* (yield* Secrets).get(SESSION_SECRET);
  if (!saved) return null;
  if ((yield* Device).kind !== "mobile" || saved.startsWith("{"))
    return yield* readSessionData(yield* evaluate(() => JSON.parse(saved)));
  // Swift Otter Agents stored only the bearer token. Look up its account before rewriting it.
  const outcome = yield* Effect.result(
    Effect.gen(function* () {
      const me = yield* readMe(saved);
      const next = { token: saved, ...fromMe(me) };
      yield* (yield* Secrets).set(SESSION_SECRET, JSON.stringify(next));
      return next;
    }),
  );
  if (outcome._tag === "Failure") {
    const error = outcome.failure;
    if (isSignedOut(error)) yield* persist(null);
    return null;
  } else return outcome.success;
});

export const loadOtterAccount = Effect.fnUntraced(function* (
  prepare?: PrepareAccount,
): Effect.fn.Return<void, Error> {
  const identity = yield* sessions;
  beginSignIn();
  identity.prepare = prepare;
  const saved = yield* savedSession().pipe(Effect.catch(() => Effect.succeed(null)));
  const next = saved?.user?.id ? saved : null;
  if (prepare) yield* prepare(next?.user.id ?? null);
  identity.login = Symbol();
  identity.current = next;
  if ((yield* Device).kind === "mobile") yield* forkForBackend(retryPhoneSignOuts());
});

export function getOtterUser(): RelayUser | null {
  return sessions.current().current?.user ?? null;
}

export function getSessionToken(): string | null {
  return sessions.current().current?.token ?? null;
}

export const relayRequest = Effect.fnUntraced(function* (
  method: HttpMethod.HttpMethod,
  route: string,
  body?: unknown,
  signal?: AbortSignal,
) {
  const { current, login } = yield* sessions;
  if (!current)
    return yield* Effect.fail(
      new ProviderSignedOut({ status: 401, message: OTTER_SIGNED_OUT_MESSAGE }),
    );
  const active = captureBackend();
  const value = yield* request(method, route, { body, token: current.token, signal }).pipe(
    Effect.catchTag("ProviderSignedOut", (err) =>
      Effect.gen(function* () {
        if (!signal?.aborted && active() && (yield* sessions).current?.user === current.user) {
          logger.warn("otter-account", "The relay ended this session; signing out");
          yield* setSession(null, login, "expired").pipe(
            Effect.mapError((error) => new OperationFailed({ message: error.message })),
          );
        }
        return yield* Effect.fail(err);
      }),
    ),
  );
  if (!active() || (yield* sessions).current?.user !== current.user)
    return yield* Effect.fail(new AccountChanged());
  return value;
});

function createClient(token: string | null, fetch: typeof globalThis.fetch) {
  const { relayUrl, deviceName, appVersion } = deviceInfo();
  return createAuthClient({
    baseURL: relayUrl,
    basePath: "/v1/auth",
    fetchOptions: {
      customFetchImpl: fetch,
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

const clients = backendState(() => new WeakMap<RelayUser, ReturnType<typeof createClient>>());
const auth = Effect.gen(function* () {
  const session = (yield* sessions).current;
  if (!session) return createClient(null, yield* sdkFetch);
  const cached = (yield* clients).get(session.user);
  if (cached) return cached;
  const client = createClient(session.token, yield* sdkFetch);
  (yield* clients).set(session.user, client);
  return client;
});

const unwrap = Effect.fnUntraced(function* <T>(
  call: (
    client: ReturnType<typeof createClient>,
  ) => Promise<
    { data: T; error: null } | { data: null; error: { status: number; message?: string } }
  >,
  started?: symbol,
): Effect.fn.Return<T, Error> {
  const active = captureBackend();
  const { current, login } = yield* sessions;
  const previous = current?.user;
  const client = yield* auth;
  const { data, error } = yield* attempt(() => call(client)).pipe(
    Effect.mapError((error) => connectionFailure(error)),
  );
  if (started && started !== (yield* sessions).attempt)
    return yield* Effect.fail(new SignInCancelledError());
  if (!active() || previous !== (yield* sessions).current?.user)
    return yield* Effect.fail(new AccountChanged());
  if (error) {
    if (
      !started &&
      error.status === 401 &&
      previous &&
      previous === (yield* sessions).current?.user
    )
      yield* setSession(null, login, "expired");
    return yield* Effect.fail(
      providerRefusal(error.status, error.message || `The relay answered ${error.status}.`, null),
    );
  }
  return data;
}, Effect.mapError(requestFailure));

function signedIn(): void {
  if (!sessions.current().current)
    throw new ProviderSignedOut({ status: 401, message: OTTER_SIGNED_OUT_MESSAGE });
}

export function cancelSignIn() {
  beginSignIn();
  currentService(GoogleSignIn).cancelSignIn();
}

export const signIn = Effect.fnUntraced(function* (authorize: () => Effect.Effect<string, Error>) {
  const started = beginSignIn();
  const idToken = yield* authorize();
  if (started !== (yield* sessions).attempt) return yield* Effect.fail(new SignInCancelledError());
  let token: string | null = null;
  const data = yield* unwrap(
    (client) =>
      client.signIn.social(
        { provider: "google", idToken: { token: idToken } },
        { onSuccess: (ctx) => void (token = ctx.response.headers.get("set-auth-token")) },
      ),
    started,
  );
  if (!data || !("user" in data) || (!token && !usesCookie())) {
    return yield* Effect.fail(
      new OperationFailed({ message: "The relay didn't return a session.", reason: "no_session" }),
    );
  }
  const { user } = data;
  const relayUser: RelayUser = {
    id: user.id,
    email: user.email,
    name: user.name || null,
    picture: user.image ?? null,
  };
  yield* setSession({ token, user: relayUser }, started);
  logger.info("otter-account", "Signed in");
  return relayUser;
}, Effect.mapError(requestFailure));

export const signInWithSession = Effect.fnUntraced(function* (
  token: string,
): Effect.fn.Return<RelayUser, Error> {
  const started = beginSignIn();
  const me = yield* readMe(token);
  yield* setSession({ token, ...fromMe(me) }, started);
  return me.user;
});

export const clearOtterSession = Effect.fnUntraced(function* (): Effect.fn.Return<void, Error> {
  beginSignIn();
  yield* setSession(null, (yield* sessions).login);
});

export const signInRedirect = Effect.fnUntraced(function* (callbackURL: string) {
  const started = beginSignIn();
  const data = yield* unwrap(
    (client) => client.signIn.social({ provider: "google", callbackURL, disableRedirect: true }),
    started,
  );
  if (!data || !("url" in data) || !data.url)
    return yield* Effect.fail(new OperationFailed({ message: "No sign-in URL." }));
  return data.url;
}, Effect.mapError(requestFailure));

export const signOut = Effect.fnUntraced(function* () {
  beginSignIn();
  const { current, login } = yield* sessions;
  if (!current) return yield* setSession(null, login, "sign-out");
  const remote =
    (yield* Device).kind === "mobile" && current.token
      ? endPhoneSession(current.token)
      : Effect.flatMap(auth, (client) => attempt(() => client.signOut()));
  yield* commit(
    remote.pipe(
      Effect.catch((error) =>
        Effect.sync(() => logger.failure("otter-account", "Couldn't end the relay session", error)),
      ),
      Effect.andThen(() => setSession(null, login, "sign-out")),
    ),
  );
});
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

export const listDevices = Effect.fnUntraced(function* (): Effect.fn.Return<OtterDevice[], Error> {
  yield* evaluate(() => signedIn());
  const [sessions, current] = yield* Effect.all(
    [unwrap((client) => client.listSessions()), unwrap((client) => client.getSession())],
    { concurrency: 2 },
  );
  return (sessions ?? [])
    .map((s) => ({
      token: s.token,
      name: deviceName(s.userAgent),
      current: s.id === current?.session.id,
      lastActiveAt: new Date(s.updatedAt).getTime(),
    }))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.lastActiveAt - a.lastActiveAt);
});

export const signOutDevice = Effect.fnUntraced(function* (
  token: string,
): Effect.fn.Return<void, Error> {
  yield* evaluate(() => signedIn());
  yield* unwrap((client) => client.revokeSession({ token }));
});

export const deleteOtterAccount = Effect.fnUntraced(function* (): Effect.fn.Return<void, Error> {
  yield* evaluate(() => signedIn());
  beginSignIn();
  const started = (yield* sessions).login;
  yield* commit(
    unwrap((client) => client.deleteUser({})).pipe(
      Effect.andThen(() => setSession(null, started, "sign-out")),
    ),
  );
});
