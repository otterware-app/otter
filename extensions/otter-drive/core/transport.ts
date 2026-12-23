import { OperationFailed } from "@otter/contracts/failures";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { current } from "./cache.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import {
  attempt,
  platform,
  subscribe,
  utf8Encode,
  connectionFailure,
  providerRefusal,
  providerFailure,
  retryAt,
  ProviderOffline,
  ProviderTimedOut,
  ProviderSignedOut,
  type ProviderFailure,
} from "@otter/core/extension-kit";
import { DEFAULT_API_URL } from "@otter/contracts/drive";
import { failure } from "./answers.ts";
import { assertCurrent, type Session, credentials, signedOut } from "./account.ts";

const readFailure = S.decodeUnknownOption(failure);

type Call = {
  init?: RequestInit;
  auth?: Session;
  folder?: string;
};

function whileRequested<A>(work: Effect.Effect<A, Error>, signal?: AbortSignal | null) {
  if (!signal) return work;
  if (signal.aborted) return Effect.interrupt;
  const cancelled = Effect.callback<never>((resume) => {
    const stop = () => resume(Effect.interrupt);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });
  return Effect.raceFirst(work, cancelled);
}

/** Gives up when the account does, and then says so, whatever else went wrong. */
const whileSignedIn = <A, E>(work: Effect.Effect<A, E>, auth?: Session) =>
  auth
    ? Effect.raceFirst(work, Deferred.await(auth.cache.ended).pipe(Effect.andThen(signedOut))).pipe(
        Effect.tapError(() => assertCurrent(auth)),
      )
    : work;

/** Drive's answer, still to be read. `init.signal` stops the reading. */
export const call = Effect.fnUntraced(function* (
  path: string,
  { init = {}, auth, folder }: Call,
): Effect.fn.Return<Response, OperationFailed | ProviderFailure> {
  const headers = new Headers(init.headers);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  if (auth && folder) headers.set("x-otterdrive-folder", folder);

  const ask = Effect.fnUntraced(function* (
    token?: string,
    refresh = false,
  ): Effect.fn.Return<Response, OperationFailed | ProviderFailure> {
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (auth) yield* assertCurrent(auth);
    const response = yield* attempt((signal) =>
      fetch(path.startsWith("https:") ? path : `${DEFAULT_API_URL}${path}`, {
        ...init,
        headers,
        credentials: "omit",
        redirect: "error",
        signal,
      }),
    ).pipe(
      Effect.mapError((error) => {
        const message = "Could not reach Otter Drive. Check your connection and try again.";
        return connectionFailure(error)._tag === "ProviderTimedOut"
          ? new ProviderTimedOut({ message })
          : new ProviderOffline({ message });
      }),
      Effect.timeoutOrElse({ duration: SILENCE_MS, orElse: silent }),
      Effect.withSpan("Drive.fetch"),
      (work) => whileSignedIn(work, auth),
    );
    if (auth && !current(auth.cache)) {
      yield* attempt(async () => response.body?.cancel()).pipe(Effect.mapError(providerFailure));
      return yield* signedOut;
    }
    if (refresh && response.status === 401) {
      yield* attempt(async () => response.body?.cancel()).pipe(Effect.mapError(providerFailure));
      return yield* new ProviderSignedOut({ status: 401, message: rejected });
    }
    return response;
  });

  let response = yield* ask(auth?.token, !!auth).pipe(
    Effect.catchTag("ProviderSignedOut", (error) =>
      auth && error.status === 401
        ? Effect.gen(function* () {
            const fresh = yield* credentials.get(auth.token).pipe(Effect.mapError(providerFailure));
            if (fresh.user !== auth.user) return yield* signedOut;
            return yield* ask(fresh.token);
          })
        : Effect.fail(error),
    ),
  );
  if (response.body && (yield* responsesTakeStreams))
    response = new Response(readWhileActive(response.body, auth, init.signal), response);
  if (response.ok) return response;

  const { status } = response;
  const answer = yield* attempt(() => response.json()).pipe(
    Effect.catch(() => Effect.succeed(null)),
  );
  const refusal = Option.getOrUndefined(readFailure(answer))?.error;
  const message =
    status === 401 && auth ? rejected : (refusal?.message ?? `Otter Drive answered ${status}.`);
  return yield* providerRefusal(
    status,
    message,
    retryAt(response.headers.get("retry-after")),
    refusal?.code,
  );
});
const rejected = "Otter Drive didn't accept your Otter account. Try again.";
const SILENCE_MS = 60_000;
const silent = () =>
  Effect.fail(new ProviderTimedOut({ message: "Otter Drive stopped answering. Try again." }));

// A large zip may take minutes. Each chunk has its own silence limit, including after the headers.
function readWhileActive(
  body: ReadableStream<Uint8Array>,
  auth?: Session,
  request?: AbortSignal | null,
) {
  const reader = body.getReader();
  let cancelled = false;
  async function cancel(reason: unknown) {
    cancelled = true;
    try {
      await reader.cancel(reason);
    } finally {
      reader.releaseLock();
    }
  }
  const next = whileSignedIn(
    whileRequested(
      attempt(() => reader.read()).pipe(
        Effect.timeoutOrElse({ duration: SILENCE_MS, orElse: silent }),
      ),
      request,
    ),
    auth,
  );
  return new ReadableStream<Uint8Array>({
    async pull(out) {
      try {
        const chunk = await Effect.runPromise(next);
        if (cancelled) return;
        if (chunk.done) {
          reader.releaseLock();
          out.close();
        } else out.enqueue(chunk.value);
      } catch (error) {
        if (cancelled) return;
        out.error(error);
        await cancel(error).catch(() => {});
      }
    },
    cancel,
  });
}

/**
 * Whether this runtime's Response holds a stream: the iPhone's (React Native's polyfill, beside
 * expo/fetch's streamed answers) makes one into the text "[object ReadableStream]". There, the
 * answer is read as it came, with no limit on silence once it has started.
 */
const responsesTakeStreams = Effect.runSync(
  Effect.cached(
    Effect.promise(async () => {
      try {
        const one = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(utf8Encode("1"));
            controller.close();
          },
        });
        return (await new Response(one).text()) === "1";
      } catch {
        return false;
      }
    }),
  ),
);

/** Drive's answer, read whole. Interrupting it stops the reading too. */
function receive<A>(
  path: string,
  how: Call,
  read: (response: Response) => Promise<A>,
): Effect.Effect<A, OperationFailed | ProviderFailure> {
  return Effect.suspend(() => {
    const stop = new AbortController();
    return call(path, { ...how, init: { ...how.init, signal: stop.signal } }).pipe(
      Effect.flatMap((response) =>
        attempt(() => read(response)).pipe(Effect.mapError(providerFailure)),
      ),
      Effect.tap(() => (how.auth ? assertCurrent(how.auth) : Effect.void)),
      Effect.onInterrupt(() => Effect.sync(() => stop.abort())),
    );
  });
}

export const download = (path: string, accept: string, how: Call = {}) =>
  receive(path, { ...how, init: { headers: { accept } } }, async (response) => ({
    type: response.headers.get("content-type") ?? "",
    bytes: new Uint8Array(await response.arrayBuffer()),
  }));

/** A request whose answer may be no JSON at all, as an upload's PUT. */
export const request = (
  path: string,
  how: Call,
): Effect.Effect<unknown, OperationFailed | ProviderFailure> =>
  receive(path, how, async (response) => {
    const text = await response.text();
    return text.trim() ? JSON.parse(text) : undefined;
  });

type Answer<A> = (input: unknown) => Effect.Effect<A, S.SchemaError>;
export const ask = <A>(answer: Answer<A>, path: string, how: Call) =>
  request(path, how).pipe(
    Effect.flatMap((value) =>
      answer(value).pipe(
        Effect.mapError(
          () =>
            new OperationFailed({
              message: "Otter Drive answered in a way Otter doesn't understand.",
            }),
        ),
      ),
    ),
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
  const { kind, onPresence } = platform();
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
