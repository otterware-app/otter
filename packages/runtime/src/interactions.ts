import { OperationFailed } from "@otter/contracts/failures";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { requestFailure } from "./connections/provider-failure.ts";
import { asError, RequestOrigin } from "./effects.ts";
import type { Interactions, Platform } from "./platform.ts";
import { service } from "./scope.ts";

const invoke = <A>(work: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => requestFailure(asError(cause)) });

function interactions({ userFiles, translator, todoistSignIn }: Interactions) {
  return {
    userFiles: {
      open: (name: string, bytes: Uint8Array) => invoke(() => userFiles.open(name, bytes)),
      save: (name: string, bytes: Uint8Array) => invoke(() => userFiles.save(name, bytes)),
      pick: () => invoke(() => userFiles.pick()),
    },
    translator: translator && {
      detect: (text: string) => invoke(() => translator.detect(text)),
      translate: (texts: string[], source: string, target: string) =>
        invoke(() => translator.translate(texts, source, target)),
    },
    todoistSignIn:
      todoistSignIn &&
      Effect.fnUntraced(function* (
        authorize: (redirectUri: string) => Effect.Effect<string, Error>,
      ) {
        const run = Effect.runPromiseWith(yield* Effect.context<never>());
        return yield* invoke((signal) => todoistSignIn((uri) => run(authorize(uri), { signal })));
      }),
  };
}

type InteractionHost = Interactions & Pick<Platform, "interactions">;

function forHost(host: InteractionHost) {
  return (origin?: number) =>
    interactions(origin !== undefined && host.interactions ? host.interactions(origin) : host);
}

const InteractionProvider = Context.Service<ReturnType<typeof forHost>>("otter/Interactions");

export const interactionServices = (host: InteractionHost) =>
  Context.make(InteractionProvider, forHost(host));

export const interactionsFor = Effect.fnUntraced(function* (origin?: number) {
  const request = origin ?? (yield* RequestOrigin);
  const provide = yield* service(InteractionProvider);
  return provide(request);
});

export const UserFiles = Effect.map(interactionsFor(), ({ userFiles }) => userFiles);
export const Translation = Effect.fnUntraced(function* (origin?: number) {
  const { translator } = yield* interactionsFor(origin);
  if (!translator)
    return yield* new OperationFailed({ message: "Translation isn't available here." });
  return translator;
});
