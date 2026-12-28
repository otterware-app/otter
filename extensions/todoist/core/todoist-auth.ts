import * as Clock from "effect/Clock";
import { OperationFailed } from "@otter/contracts/failures";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  type HttpClientError,
  HttpClientResponse,
} from "effect/http";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import {
  httpClient,
  providerRefusal,
  retryAt,
  ProviderOffline,
  ProviderTimedOut,
  attempt,
  activeAccountDataId,
  accountDataId,
  canImportLocalPreferences,
  captureAccount,
  commit,
  evaluate,
  backendState,
  broadcast,
  interactionsFor,
  Secrets,
} from "@otter/core/extension-kit";
import * as Semaphore from "effect/Semaphore";

const AUTH = "todoist-oauth";
const TOKEN = "todoist-token";
const sessionSchema = S.StructWithRest(
  S.Struct({
    clientId: S.String,
    accessToken: S.String,
    refreshToken: S.optional(S.NullOr(S.String)),
    expiresAt: S.Finite,
  }),
  [S.Record(recordKey, S.Unknown)],
);
const readSession = S.decodeUnknownEffect(S.fromJsonString(sessionSchema));
const readClient = S.decodeUnknownEffect(
  S.fromJsonString(S.Struct({ clientId: S.String, redirectUri: S.String })),
);
const readRegistration = HttpClientResponse.schemaBodyJson(
  S.Struct({ client_id: S.optional(S.NullOr(S.String)) }),
);
const readTokens = HttpClientResponse.schemaBodyJson(
  S.Struct({
    access_token: S.optional(S.String).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
    refresh_token: S.optional(S.String).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
    expires_in: S.optional(S.Finite).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
);
type Session = typeof sessionSchema.Type;

type Connection = {
  current(): boolean;
  suffix: Effect.Effect<string, Error>;
  expired: boolean;
  refreshing?: Effect.Effect<string, Error>;
  signingIn?: boolean;
};
const backend = backendState(() => ({
  connection: undefined as Connection | undefined,
  lock: Semaphore.makeUnsafe(1),
}));

export function connection(): Connection {
  const host = backend.current();
  if (!host.connection?.current()) {
    const owner = accountDataId();
    host.connection = {
      current: captureAccount(),
      // Existing device credentials belong to the original profile. After the first
      // switch, every local copy has its own keychain namespace.
      suffix: Effect.map(canImportLocalPreferences, (first) =>
        first ? "" : ":" + (owner ?? "standalone"),
      ),
      expired: owner !== activeAccountDataId(),
    };
  }
  return host.connection;
}

export const assertConnection = (owner: Connection) =>
  evaluate(() => {
    if (owner.expired || !owner.current() || owner !== connection())
      throw new Error("Todoist connection changed. Please try again.");
  });

function withSecrets<T>(
  owner: Connection | undefined,
  run: (secrets: Effect.Success<typeof Secrets>) => Effect.Effect<T, Error>,
) {
  const host = backend.current();
  const session = owner ?? connection();
  const check = () => {
    if (session.expired || !session.current() || host !== backend.current())
      throw new Error("Todoist connection changed. Please try again.");
  };
  return commit(
    Semaphore.withPermit(
      host.lock,
      Effect.gen(function* () {
        if (owner) yield* assertConnection(owner);
        yield* evaluate(check);
        const secrets = yield* Secrets;
        const suffix = yield* session.suffix;
        const key = (name: string) => name + suffix;
        const result = yield* run({
          get: (name) => secrets.get(key(name)),
          set: (name, value) => secrets.set(key(name), value),
          delete: (name) => secrets.delete(key(name)),
        });
        yield* evaluate(check);
        return result;
      }),
    ),
  );
}

function readCredential(owner: Connection) {
  return withSecrets(owner, (secrets) =>
    Effect.gen(function* () {
      const saved = yield* secrets.get(AUTH);
      if (saved) return yield* readSession(saved);
      return yield* secrets.get(TOKEN);
    }),
  );
}

export const todoistStatus = Effect.fnUntraced(function* () {
  const owner = connection();
  if (owner.expired) return { connected: false };
  const saved = yield* readCredential(owner);
  yield* assertConnection(owner);
  return { connected: Boolean(saved) };
});

// Disconnect also supersedes a connection already being written. Delayed sign-ins and
// refreshes must still own the connection they started with to change credentials.
export function replaceCredential(value: Session | string | null, owner?: Connection) {
  const host = backend.current();
  const current = captureAccount();
  return withSecrets(owner, (secrets) =>
    Effect.gen(function* () {
      const replacing = typeof value === "string" ? TOKEN : AUTH;
      const retiring = replacing === TOKEN ? AUTH : TOKEN;
      const invalidate = () => {
        if (!current() || host !== backend.current()) return;
        host.connection = undefined;
        broadcast("todoist:changed");
        broadcast("connections:changed");
      };
      if (value === null) {
        const first = yield* Effect.result(secrets.delete(TOKEN));
        yield* secrets.delete(AUTH).pipe(Effect.ensuring(Effect.sync(invalidate)));
        if (first._tag === "Failure") return yield* Effect.fail(first.failure);
        return;
      }
      const previous = yield* secrets.get(replacing);
      yield* secrets.set(replacing, typeof value === "string" ? value : JSON.stringify(value));
      yield* secrets.delete(retiring).pipe(
        Effect.catch((error) =>
          (previous === null ? secrets.delete(replacing) : secrets.set(replacing, previous)).pipe(
            Effect.mapError((rollback) => {
              invalidate();
              return new AggregateError(
                [error, rollback],
                "Todoist connection changed. Please try again.",
                { cause: rollback },
              );
            }),
            Effect.andThen(Effect.fail(error)),
          ),
        ),
      );
      invalidate();
    }),
  );
}

export const todoistClient = Effect.map(httpClient, (client) =>
  client.pipe(
    HttpClient.mapRequest(HttpClientRequest.prependUrl("https://api.todoist.com")),
    HttpClient.transformResponse(
      Effect.provideService(FetchHttpClient.RequestInit, {
        credentials: "omit",
        redirect: "error",
      }),
    ),
    HttpClient.withScope,
  ),
);

const unavailable = "Could not reach Todoist for sign-in. Check your connection and try again.";
const oauth = Effect.fnUntraced(
  function* <T>(
    decode: (
      response: HttpClientResponse.HttpClientResponse,
    ) => Effect.Effect<T, HttpClientError.HttpClientError | S.SchemaError>,
    path: string,
    body: URLSearchParams | Record<string, unknown>,
  ) {
    const client = yield* todoistClient;
    const encoded =
      body instanceof URLSearchParams
        ? HttpBody.urlParams(body)
        : yield* HttpBody.json(body).pipe(
            Effect.mapError(
              () =>
                new OperationFailed({ message: "Could not register this device with Todoist." }),
            ),
          );
    const response = yield* client
      .post(`/oauth/${path}`, { body: encoded })
      .pipe(Effect.mapError(() => new ProviderOffline({ message: unavailable })));
    if (response.status < 200 || response.status >= 300)
      return yield* providerRefusal(
        response.status,
        response.status === 429
          ? "Too many Todoist sign-in attempts. Try again later."
          : "Todoist sign-in expired or was rejected. Please connect again.",
        retryAt(response.headers["retry-after"] ?? null, yield* Clock.currentTimeMillis),
      );
    return yield* decode(response).pipe(
      Effect.mapError(
        () =>
          new OperationFailed({
            message: "Todoist returned an unreadable sign-in response.",
            reason: "unreadable_answer",
          }),
      ),
    );
  },
  Effect.scoped,
  Effect.timeoutOrElse({
    duration: 20_000,
    orElse: () => Effect.fail(new ProviderTimedOut({ message: unavailable })),
  }),
);
const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const exchange = Effect.fnUntraced(function* (
  clientId: string,
  params: Record<string, string>,
  owner: Connection,
  previous?: Session,
) {
  yield* assertConnection(owner);
  const result = yield* oauth(
    readTokens,
    "access_token",
    new URLSearchParams({ client_id: clientId, ...params }),
  );
  yield* assertConnection(owner);
  const refresh = params.grant_type === "refresh_token";
  if (!result.access_token || (refresh && !result.refresh_token)) {
    // A grace-window retry cannot recover a consumed refresh token.
    if (refresh) yield* replaceCredential(null, owner);
    return yield* Effect.fail(new Error("Please reconnect Todoist to renew your sign-in."));
  }
  const session: Session = {
    ...previous,
    clientId,
    accessToken: result.access_token,
    refreshToken: result.refresh_token,
    expiresAt: (yield* Clock.currentTimeMillis) + (result.expires_in ?? 3600) * 1000,
  };
  if (refresh) yield* withSecrets(owner, (secrets) => secrets.set(AUTH, JSON.stringify(session)));
  else yield* replaceCredential(session, owner);
  return result.access_token;
});

export const todoistAccessToken = Effect.fnUntraced(function* (
  rejectedToken?: string,
  owner: Connection = connection(),
): Effect.fn.Return<string | null, Error> {
  const session = yield* readCredential(owner);
  yield* assertConnection(owner);
  if (!session || typeof session === "string") return rejectedToken ? null : session;
  if (
    session.accessToken !== rejectedToken &&
    session.expiresAt > (yield* Clock.currentTimeMillis) + 60_000
  )
    return session.accessToken;
  if (!session.refreshToken)
    return yield* Effect.fail(
      new Error("Your Todoist sign-in expired. Connect again in Settings → Accounts."),
    );
  const refreshing = (owner.refreshing ??= yield* Effect.cached(
    exchange(
      session.clientId,
      { grant_type: "refresh_token", refresh_token: session.refreshToken },
      owner,
      session,
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          delete owner.refreshing;
        }),
      ),
    ),
  ));
  return yield* commit(refreshing);
});

export const signInTodoist = Effect.fnUntraced(function* (origin?: number) {
  const owner = connection();
  if (owner.signingIn)
    return yield* Effect.fail(new Error("A Todoist sign-in is already in progress."));
  const { todoistSignIn: authorize } = yield* interactionsFor(origin);
  if (!authorize)
    return yield* Effect.fail(new Error("Todoist browser sign-in is not available here."));
  owner.signingIn = true;
  yield* Effect.gen(function* () {
    const verifier = yield* evaluate(() => base64url(crypto.getRandomValues(new Uint8Array(32))));
    const challenge = base64url(
      new Uint8Array(
        yield* attempt(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
      ),
    );
    const state = yield* evaluate(() => base64url(crypto.getRandomValues(new Uint8Array(32))));
    let clientId = "",
      redirectUri = "";
    yield* assertConnection(owner);
    const build = Effect.fnUntraced(function* (uri: string) {
      redirectUri = uri;
      const saved = yield* withSecrets(owner, (secrets) => secrets.get("todoist-client"));
      const client = saved ? yield* readClient(saved) : null;
      if (client?.redirectUri === uri) clientId = client.clientId;
      else {
        const registered = yield* oauth(readRegistration, "register", {
          client_name: "Otter",
          client_uri: "https://otter.otterware.app",
          redirect_uris: [uri],
          scope: "data:read_write data:delete",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        });
        if (!registered.client_id)
          return yield* Effect.fail(
            new Error("Todoist could not register this device. Try again."),
          );
        clientId = registered.client_id;
        yield* withSecrets(owner, (secrets) =>
          secrets.set("todoist-client", JSON.stringify({ clientId, redirectUri: uri })),
        );
      }
      return `https://app.todoist.com/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: uri, scope: "data:read_write,data:delete", state, response_type: "code", code_challenge: challenge, code_challenge_method: "S256" })}`;
    });
    const answer = yield* authorize(build);
    const callback = yield* evaluate(() => new URL(answer));
    if (
      callback.origin + callback.pathname !== redirectUri ||
      callback.searchParams.get("state") !== state
    )
      return yield* Effect.fail(new Error("Todoist sign-in could not be verified. Try again."));
    const code = callback.searchParams.get("code");
    if (callback.searchParams.has("error") || !code)
      return yield* Effect.fail(new Error("Todoist sign-in was cancelled or denied."));
    yield* commit(
      exchange(
        clientId,
        {
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        },
        owner,
      ),
    );
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        delete owner.signingIn;
      }),
    ),
  );
});
