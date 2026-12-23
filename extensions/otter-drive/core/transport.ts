import * as Clock from "effect/Clock";
import { OperationFailed } from "@otter/contracts/failures";
import { DEFAULT_API_URL } from "@otter/contracts/drive";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  httpClient,
  httpCause,
  Device,
  subscribe,
  utf8Decode,
  connectionFailure,
  providerRefusal,
  providerFailure,
  retryAt,
  ProviderTimedOut,
  ProviderSignedOut,
} from "@otter/core/extension-kit";
import { failure } from "./answers.ts";
import { assertCurrent, type Session, credentials, signedOut } from "./account.ts";

const readFailure = S.decodeUnknownOption(S.fromJsonString(failure));
const readJson = S.decodeUnknownEffect(S.fromJsonString(S.Unknown));
const unreadable = () =>
  new OperationFailed({
    message: "Otter Drive answered in a way Otter doesn't understand.",
  });
const rejected = "Otter Drive didn't accept your Otter account. Try again.";
const SILENCE_MS = 60_000;
const silent = () => new ProviderTimedOut({ message: "Otter Drive stopped answering. Try again." });

export type Write = Pick<HttpClientRequest.Options, "method" | "headers" | "body"> & {
  json?: unknown;
};
type Call = { init?: Write; auth?: Session; folder?: string };

const whileSignedIn = <A, E, R>(work: Effect.Effect<A, E, R>, auth?: Session) =>
  auth
    ? Effect.raceFirst(work, Deferred.await(auth.cache.ended).pipe(Effect.andThen(signedOut))).pipe(
        Effect.tapError(() => assertCurrent(auth)),
      )
    : work;

const driveClient = Effect.map(httpClient, (client) =>
  client.pipe(
    HttpClient.mapRequest((request) =>
      request.url.startsWith("https:")
        ? request
        : HttpClientRequest.prependUrl(request, DEFAULT_API_URL),
    ),
    HttpClient.transformResponse(
      Effect.provideService(FetchHttpClient.RequestInit, {
        credentials: "omit",
        redirect: "error",
      }),
    ),
    HttpClient.withScope,
  ),
);

const withinSilenceLimit = Effect.timeoutOrElse({
  duration: SILENCE_MS,
  orElse: () => Effect.fail(silent()),
});

const readBody = (response: HttpClientResponse.HttpClientResponse) =>
  Stream.transformPull(response.stream, (pull) => Effect.succeed(withinSilenceLimit(pull))).pipe(
    Stream.catchTag("HttpClientError", (error) =>
      error.reason._tag === "EmptyBodyError"
        ? Stream.empty
        : Stream.fail(providerFailure(httpCause(error))),
    ),
    Stream.mkUint8Array,
  );

const receive = Effect.fnUntraced(function* (
  path: string,
  { init = {}, auth, folder }: Call,
  accept = "application/json",
) {
  const client = yield* driveClient;
  const body =
    init.json === undefined
      ? init.body
      : yield* HttpBody.json(init.json).pipe(Effect.mapError(providerFailure));
  const request = HttpClientRequest.make(init.method ?? "GET")(path, {
    accept,
    body,
    headers: init.headers,
  });
  const target =
    auth && folder ? HttpClientRequest.setHeader(request, "x-otterdrive-folder", folder) : request;
  const ask = Effect.fnUntraced(function* (token: string | undefined, refresh = false) {
    if (auth) yield* assertCurrent(auth);
    const response = yield* client
      .execute(token ? HttpClientRequest.bearerToken(target, token) : target)
      .pipe(
        Effect.mapError((error) =>
          connectionFailure(
            httpCause(error),
            "Could not reach Otter Drive. Check your connection and try again.",
          ),
        ),
        withinSilenceLimit,
        Effect.withSpan("Drive.fetch"),
      );
    if (auth) yield* assertCurrent(auth);
    const { status, headers } = response;
    if (refresh && status === 401)
      return yield* new ProviderSignedOut({ status, message: rejected });
    if (status < 200 || status >= 300) {
      const bytes = yield* readBody(response).pipe(Effect.orElseSucceed(() => null));
      const refusal = bytes
        ? Option.getOrUndefined(readFailure(utf8Decode(bytes)))?.error
        : undefined;
      const message =
        status === 401 && auth ? rejected : (refusal?.message ?? `Otter Drive answered ${status}.`);
      return yield* providerRefusal(
        status,
        message,
        retryAt(headers["retry-after"] ?? null, yield* Clock.currentTimeMillis),
        refusal?.code,
      );
    }
    const bytes = yield* readBody(response);
    if (auth) yield* assertCurrent(auth);
    return { type: headers["content-type"] ?? "", bytes };
  }, Effect.scoped);
  return yield* whileSignedIn(ask(auth?.token, !!auth), auth).pipe(
    Effect.catchTag("ProviderSignedOut", (error) =>
      auth && error.status === 401
        ? Effect.gen(function* () {
            const fresh = yield* credentials.get(auth.token).pipe(Effect.mapError(providerFailure));
            if (fresh.user !== auth.user) return yield* signedOut;
            return yield* whileSignedIn(ask(fresh.token), auth);
          })
        : Effect.fail(error),
    ),
  );
});

export const download = (path: string, accept: string, how: Call = {}) =>
  receive(path, how, accept);

export const request = Effect.fnUntraced(function* (path: string, how: Call) {
  const { bytes } = yield* receive(path, how);
  const text = utf8Decode(bytes);
  if (!text.trim()) return undefined;
  return yield* readJson(text).pipe(Effect.mapError(unreadable));
});

type Answer<A> = (input: unknown) => Effect.Effect<A, S.SchemaError>;
export const ask = <A>(answer: Answer<A>, path: string, how: Call) =>
  request(path, how).pipe(
    Effect.flatMap((value) => answer(value).pipe(Effect.mapError(unreadable))),
  );

const waitFor = (onPresence: (listener: (present: boolean) => void) => () => void, here: boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      yield* subscribe(() =>
        onPresence((present) => {
          if (present === here) Deferred.doneUnsafe(ready, Effect.void);
        }),
      );
      yield* Deferred.await(ready);
    }),
  );

// iOS can suspend JavaScript for hours while a listing's silence timer keeps aging.
// Restart only these reads on return. A write may already have reached Drive.
export const askList = Effect.fnUntraced(function* <A>(
  answer: Answer<A>,
  path: string,
  auth: Session,
  folder?: string,
) {
  const { kind, onPresence } = yield* Device;
  const read = ask(answer, path, { auth, folder });
  if (kind !== "mobile" || !onPresence) return yield* read;
  const listing = Effect.gen(function* () {
    for (;;) {
      yield* waitFor(onPresence, true);
      const result = yield* Effect.raceFirst(
        read.pipe(Effect.map((value) => ({ value }))),
        waitFor(onPresence, false),
      );
      if (result) return result.value;
    }
  });
  return yield* whileSignedIn(listing, auth);
});
