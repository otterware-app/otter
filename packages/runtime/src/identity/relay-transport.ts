import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import { OperationFailed, ProviderTimedOut, isProviderFailure } from "@otter/contracts/failures";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  type HttpMethod,
} from "effect/http";
import { httpCause, httpClient } from "../http.ts";
import { unlessAborted } from "../pool.ts";
import { Device } from "../services.ts";
import { connectionFailure, providerRefusal, retryAt } from "../connections/provider-failure.ts";

export const RelayTraceHeaders = Context.Reference<() => Record<string, string> | undefined>(
  "otter/RelayTraceHeaders",
  { defaultValue: () => () => undefined },
);

const refusal = HttpClientResponse.schemaBodyJson(S.Struct({ error: S.optional(S.String) }));
const readBody = HttpClientResponse.schemaBodyJson(S.Json);

export const relayClient = Effect.fnUntraced(function* (
  relayUrl: string,
  relaySession: "cookie" | "bearer",
) {
  const traceHeaders = yield* RelayTraceHeaders;
  return (yield* httpClient).pipe(
    HttpClient.mapRequest(HttpClientRequest.prependUrl(relayUrl)),
    HttpClient.mapRequest((request) => {
      if (!/^https:\/\/relay(?:\.mail)?\.otterware\.app\//.test(request.url)) return request;
      const headers = traceHeaders();
      return headers ? HttpClientRequest.setHeaders(request, headers) : request;
    }),
    HttpClient.transformResponse(
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "error",
        credentials: relaySession === "cookie" ? "include" : "omit",
      }),
    ),
    HttpClient.transformResponse(Effect.withSpan("relay.request")),
    HttpClient.withScope,
  );
});

export const request = Effect.fnUntraced(function* (
  method: HttpMethod.HttpMethod,
  route: string,
  opts: { body?: unknown; token?: string | null; signal?: AbortSignal } = {},
) {
  const { relayUrl, relaySession } = yield* Device;
  const client = yield* relayClient(relayUrl, relaySession);
  const run = Effect.gen(function* () {
    const message = HttpClientRequest.make(method)(route, {
      headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {},
      body:
        opts.body === undefined
          ? undefined
          : HttpBody.raw(JSON.stringify(opts.body), { contentType: "application/json" }),
    });
    const response = yield* client
      .execute(message)
      .pipe(Effect.mapError((error) => httpCause(error)));
    if (response.status < 200 || response.status >= 300) {
      const body = yield* refusal(response).pipe(Effect.orElseSucceed(() => null));
      return yield* providerRefusal(
        response.status,
        body?.error || `The relay answered ${response.status}.`,
        retryAt(response.headers["retry-after"] ?? null, yield* Clock.currentTimeMillis),
      );
    }
    if (response.status === 204) return null;
    return yield* readBody(response).pipe(
      Effect.mapError(
        (error) => new OperationFailed({ message: error.message, reason: "unreadable_answer" }),
      ),
    );
  });
  return yield* unlessAborted(Effect.scoped(run), opts.signal).pipe(
    Effect.mapError((error) =>
      isProviderFailure(error) || S.is(OperationFailed)(error)
        ? error
        : connectionFailure(error, `Can't reach Otter's servers (${String(error)}).`),
    ),
    Effect.timeoutOrElse({
      duration: 20_000,
      orElse: () =>
        Effect.fail(
          new ProviderTimedOut({
            message: "Can't reach Otter's servers (TimeoutError: The request timed out.).",
          }),
        ),
    }),
  );
});
