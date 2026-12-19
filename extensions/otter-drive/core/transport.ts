import { current } from "./cache.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { attempt, platform, subscribe, utf8Encode } from "@otter/core/extension-kit";
import { DEFAULT_API_URL } from "@otter/contracts/drive";
import { assertCurrent, type Session, SIGN_IN, credentials } from "./account.ts";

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

export class DriveHttpError extends Error {
  readonly code: string | undefined;

  constructor(code: string | undefined, message: string) {
    super(message);
    this.code = code;
  }
}

export async function call(
  path: string,
  init: RequestInit = {},
  auth: Session | null = null,
  folderId?: string,
  renewed = false,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  if (auth) {
    headers.set("authorization", `Bearer ${auth.token}`);
    if (folderId) headers.set("x-otterdrive-folder", folderId);
  }
  if (auth) assertCurrent(auth);
  const lifetime = auth?.cache.lifetime.signal;
  const fetchResponse = attempt((signal) =>
    fetch(path.startsWith("https:") ? path : `${DEFAULT_API_URL}${path}`, {
      ...init,
      headers,
      credentials: "omit",
      redirect: "error",
      signal,
    }),
  ).pipe(
    Effect.mapError(
      () => new Error("Could not reach Otter Drive. Check your connection and try again."),
    ),
    Effect.timeoutOrElse({ duration: SILENCE_MS, orElse: silent }),
    Effect.withSpan("Drive.fetch"),
  );
  let response = await Effect.runPromise(whileRequested(fetchResponse, init.signal), {
    signal: lifetime,
  }).catch((error: unknown) => {
    if (auth) assertCurrent(auth);
    throw error;
  });
  if (auth && !current(auth.cache)) {
    await response.body?.cancel();
    throw new Error(SIGN_IN);
  }
  if (response.status === 401 && auth && !renewed) {
    await response.body?.cancel();
    const fresh = await Effect.runPromise(credentials.get(auth.token));
    if (fresh.user !== auth.user) throw new Error(SIGN_IN);
    return call(path, init, { ...auth, token: fresh.token }, folderId, true);
  }
  if (response.body && (await Effect.runPromise(responsesTakeStreams)))
    response = new Response(readWhileActive(response.body, lifetime, init.signal), response);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string } | string;
    } | null;
    const error = typeof body?.error === "string" ? { message: body.error } : body?.error;
    throw new DriveHttpError(
      error?.code,
      response.status === 401 && auth
        ? "Otter Drive didn't accept your Otter account. Try again."
        : (error?.message ?? `Otter Drive answered ${response.status}.`),
    );
  }
  return response;
}

const SILENCE_MS = 60_000;
const silent = () => Effect.fail(new Error("Otter Drive stopped answering. Try again."));

// A large zip may take minutes. Each chunk has its own silence limit, including after the headers.
function readWhileActive(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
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
  const next = attempt(() => reader.read()).pipe(
    Effect.timeoutOrElse({ duration: SILENCE_MS, orElse: silent }),
  );
  return new ReadableStream<Uint8Array>({
    async pull(out) {
      try {
        const chunk = await Effect.runPromise(whileRequested(next, request), { signal });
        if (cancelled) return;
        if (signal?.aborted) throw new Error(SIGN_IN);
        if (chunk.done) {
          reader.releaseLock();
          out.close();
        } else out.enqueue(chunk.value);
      } catch (error) {
        if (cancelled) return;
        out.error(signal?.aborted ? new Error(SIGN_IN) : error);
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

export async function request<T>(
  path: string,
  init: RequestInit = {},
  auth: Session | null = null,
  folderId?: string,
) {
  const response = await call(path, init, auth, folderId);
  // An upload's PUT may answer with no JSON.
  const value = await response.text();
  if (auth && !current(auth.cache)) throw new Error(SIGN_IN);
  return (value.trim() ? JSON.parse(value) : undefined) as T;
}

// iOS can suspend JavaScript for hours while a listing's silence timer keeps aging.
// Restart only these reads on return. A write may already have reached Drive.
export async function requestList<T>(path: string, auth: Session, folderId?: string): Promise<T> {
  const { kind, onPresence } = platform();
  if (kind !== "mobile" || !onPresence) return request<T>(path, {}, auth, folderId);

  const waitFor = (active: boolean) =>
    Effect.scoped(
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        yield* subscribe(() =>
          onPresence((present) => {
            if (present === active) Deferred.doneUnsafe(ready, Effect.void);
          }),
        );
        yield* Deferred.await(ready);
      }),
    );
  const read = attempt((signal) => request<T>(path, { signal }, auth, folderId));
  const listing = Effect.gen(function* () {
    for (;;) {
      yield* waitFor(true);
      const result = yield* Effect.raceFirst(
        read.pipe(Effect.map((value) => ({ value }))),
        waitFor(false),
      );
      if (result) return result.value;
    }
  });
  return Effect.runPromise(listing, { signal: auth.cache.lifetime.signal }).catch(
    (error: unknown) => {
      assertCurrent(auth);
      throw error;
    },
  );
}
