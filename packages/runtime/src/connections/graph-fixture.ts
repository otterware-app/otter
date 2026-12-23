import { vi } from "vite-plus/test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import type { MicrosoftAuth } from "../platform.ts";
import { makeResources, RuntimeResources } from "../scope.ts";
import { MicrosoftSignIn } from "../services.ts";

export const ME = "me@contoso.test";

function graphFixture() {
  let token = 0;
  return {
    fetch: vi.fn<typeof fetch>(),
    getAccessToken: vi.fn<MicrosoftAuth["getAccessToken"]>(() =>
      Effect.succeed(`token-${++token}`),
    ),
  };
}

export const Graph = Context.Service<ReturnType<typeof graphFixture>>("test/Graph");

export const graphLayer = Layer.effectContext(
  Effect.gen(function* () {
    const graph = graphFixture();
    return Context.make(Graph, graph).pipe(
      Context.add(RuntimeResources, yield* makeResources),
      Context.add(FetchHttpClient.Fetch, graph.fetch),
      Context.add(MicrosoftSignIn, {
        getAccessToken: graph.getAccessToken,
        available: vi.fn(),
        load: vi.fn(),
        addAccount: vi.fn(),
        cancelSignIn: vi.fn(),
        isSignedIn: vi.fn(),
        getIdToken: vi.fn(),
        removeTokens: vi.fn(),
      }),
    );
  }),
);
