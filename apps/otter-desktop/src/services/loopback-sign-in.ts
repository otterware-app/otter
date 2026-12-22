import * as Deferred from "effect/Deferred";
import { createHash, randomBytes } from "node:crypto";
import * as http from "node:http";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import { SignInCancelledError, SignInTimedOutError } from "@otter/core";
import { asError } from "@otter/shared/effects";
import { signInPage } from "@otter/shared/sign-in-page";

import { requestMain } from "../main-link.ts";

type Provider = "Google" | "Microsoft";
type AuthorizationParameters = Effect.Effect<Record<string, string>, Error>;

// Google's web OAuth clients register this exact port. Desktop clients accept any port.
const GOOGLE_PORT = 42813;

function listen(provider: Provider) {
  return Effect.callback<http.Server, Error>((resume) => {
    const server = http.createServer();
    let port = provider === "Google" ? GOOGLE_PORT : 0;
    const onError = (error: NodeJS.ErrnoException) => {
      if (error.code !== "EADDRINUSE" || port === 0) {
        resume(Effect.fail(error));
        return;
      }
      port = 0;
      server.listen(port, "127.0.0.1");
    };
    server.on("error", onError);
    server.once("listening", () => {
      server.off("error", onError);
      resume(Effect.succeed(server));
    });
    server.listen(port, "127.0.0.1");
  });
}

function close(server: http.Server) {
  return Effect.callback<void>((resume) => {
    server.close(() => resume(Effect.void));
    server.closeAllConnections();
  });
}

function requestCode(
  server: http.Server,
  provider: Provider,
  endpoint: string,
  params: Record<string, string>,
) {
  const address = server.address();
  if (!address || typeof address === "string") {
    return Effect.fail(new Error(`Couldn't listen for the ${provider} sign-in.`));
  }
  // Microsoft matches the literal localhost hostname for desktop clients.
  const host = provider === "Microsoft" ? "localhost" : "127.0.0.1";
  const redirectUri = `http://${host}:${address.port}`;
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const url = new URL(endpoint);
  url.search = new URLSearchParams({
    ...params,
    redirect_uri: redirectUri,
    response_type: "code",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();

  return Effect.callback<{ code: string; redirectUri: string; verifier: string }, Error>(
    (resume) => {
      server.once("error", (error) => resume(Effect.fail(error)));
      server.on("request", (req, res) => {
        const query = URL.parse(req.url ?? "/", redirectUri)?.searchParams;
        const error = query?.get("error");
        const code = query?.get("code");
        if (!query || (!error && !code)) {
          res.writeHead(404).end();
          return;
        }

        const finish = (status: number, title: string, detail: string, result: Error | string) => {
          res.writeHead(status, {
            "Content-Type": "text/html; charset=utf-8",
            Connection: "close",
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
          });
          res.once("close", () =>
            resume(
              result instanceof Error
                ? Effect.fail(result)
                : Effect.succeed({ code: result, redirectUri, verifier }),
            ),
          );
          res.end(signInPage({ title, detail, ok: status === 200 }));
        };
        if (query.get("state") !== state) {
          finish(
            400,
            "This sign-in link is stale",
            "Return to Otter and try again.",
            new Error(`${provider} sign-in returned an unexpected state.`),
          );
        } else if (error) {
          const detail = provider === "Microsoft" ? query.get("error_description") || error : error;
          finish(
            400,
            "Sign-in cancelled",
            "You can close this tab.",
            error === "access_denied"
              ? new SignInCancelledError()
              : new Error(`${provider} sign-in failed: ${detail}`),
          );
        } else {
          finish(200, "Signed in", "You can close this tab and return to Otter.", code!);
        }
      });
      requestMain("openExternal", { url: url.toString() }).catch((error: unknown) =>
        resume(Effect.fail(asError(error))),
      );
    },
  );
}

export function loopbackSignIn(provider: Provider, endpoint: string) {
  const port = Semaphore.makeUnsafe(1);
  let current: Deferred.Deferred<never, SignInCancelledError> | undefined;
  const cancelSignIn = () => {
    if (current) Deferred.doneUnsafe(current, Effect.fail(new SignInCancelledError()));
  };

  const authorize = Effect.fnUntraced(function* (parameters: AuthorizationParameters) {
    cancelSignIn();
    const cancelled = Deferred.makeUnsafe<never, SignInCancelledError>();
    current = cancelled;
    const signIn = Effect.gen(function* () {
      const params = yield* parameters;
      return yield* Effect.acquireUseRelease(
        listen(provider),
        (server) => requestCode(server, provider, endpoint, params),
        close,
      );
    }).pipe(
      Effect.timeoutOrElse({
        duration: "5 minutes",
        orElse: () =>
          Effect.fail(
            new SignInTimedOutError(
              `${provider} sign-in timed out. Try adding the ${provider === "Google" ? "account" : "mailbox"} again.`,
            ),
          ),
      }),
    );
    return yield* Effect.raceFirst(
      Deferred.await(cancelled),
      Semaphore.withPermit(port, signIn),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (current === cancelled) current = undefined;
        }),
      ),
    );
  });

  return { authorize, cancelSignIn };
}
