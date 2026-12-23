import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect, it, vi } from "vite-plus/test";
import { RequestOrigin } from "./effects.ts";
import { interactionsFor, interactionServices, Translation, UserFiles } from "./interactions.ts";
import type { Interactions } from "./platform.ts";

function windowInteractions(name: string): Interactions {
  return {
    userFiles: {
      open: vi.fn(async () => {}),
      save: vi.fn(async () => true),
      pick: async () => [{ name, bytes: Uint8Array.of(1), mimeType: "text/plain" }],
    },
    translator: {
      detect: async () => ({ language: name, confidence: 1 }),
      translate: async () => ({ status: "ok", texts: [name] }),
    },
    todoistSignIn: async (authorize) => authorize(name),
  };
}

it("routes concurrent pickers and sign-in callbacks to their requesting windows", async () => {
  const host = {
    ...windowInteractions("main"),
    interactions: (origin: number) => windowInteractions(String(origin)),
  };
  const request = Effect.gen(function* () {
    const files = yield* UserFiles;
    const [file] = yield* files.pick();
    const translator = yield* Translation();
    const { language } = yield* translator.detect("Hello");
    const { todoistSignIn } = yield* interactionsFor();
    const callback = yield* todoistSignIn!((uri) =>
      Effect.map(RequestOrigin, (origin) => [uri, origin].join("/")),
    );
    return [file?.name, language, callback];
  });
  const result = await Effect.runPromise(
    Effect.all(
      [
        request,
        Effect.provideService(request, RequestOrigin, 0),
        Effect.provideService(request, RequestOrigin, 8),
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.provide(interactionServices(host))),
  );
  expect(result).toEqual([
    ["main", "main", "main/"],
    ["0", "0", "0/0"],
    ["8", "8", "8/8"],
  ]);
});

it("honors the explicit window for file dialogs", async () => {
  const main = windowInteractions("main");
  const other = windowInteractions("other");
  const interactions = vi.fn(() => other);
  const bytes = Uint8Array.of(2);
  await Effect.runPromise(
    Effect.gen(function* () {
      const { userFiles } = yield* interactionsFor(7);
      yield* userFiles.open("proof", bytes);
      yield* userFiles.save("report", bytes);
    }).pipe(
      Effect.provideService(RequestOrigin, 8),
      Effect.provide(interactionServices({ ...main, interactions })),
    ),
  );
  expect(interactions).toHaveBeenCalledExactlyOnceWith(7);
  expect(other.userFiles.open).toHaveBeenCalledWith("proof", bytes);
  expect(other.userFiles.save).toHaveBeenCalledWith("report", bytes);
  expect(main.userFiles.open).not.toHaveBeenCalled();
  expect(main.userFiles.save).not.toHaveBeenCalled();
});

it("cancels the authorization callback when sign-in is interrupted", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { todoistSignIn } = yield* interactionsFor();
      const started = yield* Deferred.make<AbortSignal>();
      const signingIn = yield* Effect.forkChild(
        todoistSignIn!(() =>
          Effect.promise((signal) => {
            Deferred.doneUnsafe(started, Effect.succeed(signal));
            return new Promise<never>((_, reject) =>
              signal.addEventListener("abort", () => reject(signal.reason)),
            );
          }),
        ),
      );
      const signal = yield* Deferred.await(started);
      expect(signal.aborted).toBe(false);
      yield* Fiber.interrupt(signingIn);
      expect(signal.aborted).toBe(true);
    }).pipe(Effect.provide(interactionServices(windowInteractions("main")))),
  );
});
