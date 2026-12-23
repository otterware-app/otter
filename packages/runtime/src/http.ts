import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { throwIfAborted, unlessAborted } from "./pool.ts";

export const HttpTransport = Context.Reference<{
  client?: HttpClient.HttpClient;
}>("otter/HttpTransport", {
  defaultValue: () => ({}),
});

const fetchClient = Effect.provide(HttpClient.HttpClient, FetchHttpClient.layer);

export const httpClient = Effect.gen(function* () {
  const provided = yield* Effect.serviceOption(HttpClient.HttpClient);
  const transport = yield* HttpTransport;
  const client = transport.client ?? Option.getOrUndefined(provided) ?? (yield* fetchClient);
  return HttpClient.transformResponse(
    client,
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  );
});

export function httpCause(error: HttpClientError.HttpClientError): Error {
  const cause = error.reason.cause;
  return cause instanceof Error ? cause : new Error("The request failed.", { cause });
}

export function clientForFetch(fetch: typeof globalThis.fetch) {
  return Effect.map(fetchClient, (client) =>
    HttpClient.transformResponse(client, Effect.provideService(FetchHttpClient.Fetch, fetch)),
  );
}

export const sdkFetch = Effect.gen(function* () {
  const client = yield* httpClient;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const send = Effect.fnUntraced(function* (input: Request) {
    const request = HttpClientRequest.fromWeb(input);
    let outbound = request;
    if (request.body._tag === "Raw") {
      const contentType = request.body.contentType;
      const body = contentType?.startsWith("application/json")
        ? yield* Effect.tryPromise(() => input.text())
        : yield* Effect.tryPromise(() => input.arrayBuffer());
      outbound = HttpClientRequest.setBody(request, HttpBody.raw(body, { contentType }));
    }
    const response = yield* client.execute(outbound);
    return Option.getOrElse(HttpClientResponse.toWeb(response), () => {
      const empty = request.method === "HEAD" || [204, 205, 304].includes(response.status);
      return new Response(empty ? null : Stream.toReadableStream(response.stream), {
        status: response.status,
        headers: response.headers,
      });
    });
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    throwIfAborted(request.signal);
    const options = {
      ...init,
      credentials: request.credentials,
      redirect: request.redirect ?? init?.redirect,
    };
    const work = send(request).pipe(Effect.provideService(FetchHttpClient.RequestInit, options));
    return run(unlessAborted(work, request.signal));
  };
  return fetch;
});
