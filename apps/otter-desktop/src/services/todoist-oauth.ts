import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import { createServer } from "node:http";
import { signInPage } from "@otter/shared/sign-in-page";

import { requestMain } from "../main-link.ts";

export function todoistSignIn(
  authorize: (redirectUri: string) => Promise<string>,
): Promise<string> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const callback = Deferred.makeUnsafe<string>();
        let expectedState = "";
        const server = createServer((req, res) => {
          const url = new URL(req.url ?? "/", "http://localhost");
          if (
            url.pathname !== "/todoist/callback" ||
            !expectedState ||
            url.searchParams.get("state") !== expectedState
          ) {
            res.writeHead(400).end("Invalid sign-in callback.");
            return;
          }
          res
            .writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "Referrer-Policy": "no-referrer",
            })
            .end(
              signInPage({
                title: "Connected to Todoist",
                detail: "You can close this window and return to Otter.",
                ok: true,
              }),
            );
          Deferred.doneUnsafe(callback, Effect.succeed(req.url!));
        });
        yield* Effect.addFinalizer(() =>
          Effect.callback<void>((resume) => {
            server.close(() => resume(Effect.void));
            server.closeAllConnections();
          }),
        );
        yield* Effect.callback<void, Error>((resume) => {
          server.once("error", (e) => resume(Effect.fail(e)));
          server.listen(0, "localhost", () => resume(Effect.void));
        });
        const address = server.address();
        if (!address || typeof address === "string")
          return yield* Effect.fail(new Error("Could not start Todoist sign-in."));
        const origin = `http://localhost:${address.port}`;
        const url = yield* attempt(() => authorize(`${origin}/todoist/callback`));
        expectedState = yield* evaluate(() => new URL(url).searchParams.get("state") ?? "");
        yield* attempt(() => requestMain("openExternal", { url }));
        const path = yield* Deferred.await(callback).pipe(
          Effect.timeoutOrElse({
            duration: "5 minutes",
            orElse: () => Effect.fail(new Error("Todoist sign-in timed out. Try again.")),
          }),
        );
        return `${origin}${path}`;
      }),
    ),
  );
}
