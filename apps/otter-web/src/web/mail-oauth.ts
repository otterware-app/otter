import * as Clock from "effect/Clock";
import { HttpBody, HttpClient, HttpClientResponse } from "effect/http";
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { ProviderSignedOut, OperationFailed } from "@otter/contracts/failures";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import type { ResourceKind, SharedMailAccess } from "@otter/contracts";
import type { DemoGmailMailbox, DemoOutlookMailbox } from "@otter/contracts/demo";
import type { OutlookSignInResult } from "@otter/contracts/relay";
import {
  requestFailure,
  captureAuthorization,
  backendState,
  oauthTokens,
  SignInCancelledError,
  type GoogleAuth,
  type MicrosoftAuth,
  Files,
  relayClient,
  httpCause,
} from "@otter/core";

import type { Page } from "./platform";
import { SIGN_IN_CANCELLED, type GoogleSignInResult } from "./protocol";

const cancelled = S.is(S.Struct({ message: S.Literal(SIGN_IN_CANCELLED) }));

const storedToken = S.StructWithRest(
  S.Struct({ sealed: S.String, accessToken: S.String, expiresAt: S.Finite }),
  [S.Record(recordKey, S.Unknown)],
);
type Stored = typeof storedToken.Type;
const readTokens = S.decodeUnknownEffect(S.fromJsonString(S.Record(recordKey, S.Unknown)));
const isStored = S.is(storedToken);
const tokenFields = { accessToken: S.String, expiresIn: S.Finite };
const readRefresh = S.decodeUnknownEffect(
  S.Struct({
    ...tokenFields,
    idToken: S.optional(S.NullOr(S.String)),
    sealed: S.optional(S.NullOr(S.String)),
  }),
);
const readSignIn = S.decodeUnknownEffect(
  S.Struct({
    ...tokenFields,
    email: S.String,
    name: S.String,
    sealed: S.String,
    picture: S.optional(S.NullOr(S.String)),
    sharedMail: S.optional(S.Literals(["address", "directory"])),
    granted: S.optional(S.mutable(S.Array(S.Literals(["mail", "calendar"])))),
  }),
);
const readAvailability = HttpClientResponse.schemaBodyJson(
  S.Struct({ outlook: S.optional(S.Unknown) }),
);
type SignIn = GoogleSignInResult | OutlookSignInResult;
type MailOAuthHost = { relayUrl: string; page: Page };

const json = (value: unknown) =>
  HttpBody.raw(JSON.stringify(value), { contentType: "application/json" });

function webMailOAuth(provider: "gmail" | "outlook", { relayUrl, page }: MailOAuthHost) {
  const issuer = provider === "gmail" ? "Google" : "Microsoft";
  const file = issuer.toLowerCase() + "-tokens.json";
  const refresh = Effect.fnUntraced(function* (stored: Stored) {
    const client = yield* relayClient(relayUrl, "cookie");
    const response = yield* client
      .post(`/v1/${provider}/token`, { body: json({ sealed: stored.sealed }) })
      .pipe(Effect.mapError((error) => requestFailure(httpCause(error))));
    if (response.status === 410)
      return yield* new ProviderSignedOut({ message: `${issuer} sign-in expired.`, status: 410 });
    if (response.status < 200 || response.status >= 300)
      return yield* Effect.fail(
        new OperationFailed({
          message: `Couldn't refresh the ${issuer} sign-in (${response.status}).`,
        }),
      );
    const body = yield* response.json.pipe(
      Effect.mapError(httpCause),
      Effect.flatMap(readRefresh),
      Effect.mapError(requestFailure),
    );
    // Microsoft rotates the refresh token. Google keeps the original seal.
    const sealed = provider === "gmail" ? stored.sealed : body.sealed;
    if (!sealed)
      return yield* Effect.fail(
        new OperationFailed({ message: "Microsoft did not return a refresh token." }),
      );
    return {
      tokens: {
        ...stored,
        sealed,
        accessToken: body.accessToken,
        expiresAt: (yield* Clock.currentTimeMillis) + body.expiresIn * 1000,
      },
      idToken: body.idToken,
    };
  }, Effect.scoped);
  const extras = backendState(() => new Map<string, unknown>());
  const store = oauthTokens<Stored>(provider, {
    read: Effect.fnUntraced(function* () {
      const unreadable = yield* extras;
      const files = yield* Files;
      const bytes = yield* files.read(file);
      const tokens = new Map<string, Stored>();
      if (bytes) {
        const saved = yield* readTokens(new TextDecoder().decode(bytes));
        for (const [id, value] of Object.entries(saved)) {
          if (isStored(value)) tokens.set(id, value);
          else unreadable.set(id, value);
        }
      }
      return tokens;
    }),
    write: (entries) =>
      Effect.gen(function* () {
        const unreadable = yield* extras;
        const files = yield* Files;
        yield* files.write(file, JSON.stringify(Object.fromEntries([...unreadable, ...entries])));
        for (const id of entries.keys()) unreadable.delete(id);
      }),
    refresh: (stored) =>
      refresh(stored).pipe(Effect.catchTag("ProviderSignedOut", () => Effect.succeed(null))),
  });

  const keep = Effect.fnUntraced(function* (result: SignIn, check: (id: string) => void) {
    const account = yield* store.save(
      {
        email: result.email,
        name: result.name,
        picture: "picture" in result ? (result.picture ?? undefined) : undefined,
      },
      {
        sealed: result.sealed,
        accessToken: result.accessToken,
        expiresAt: (yield* Clock.currentTimeMillis) + result.expiresIn * 1000,
      },
      check,
    );
    return {
      ...account,
      granted: result.granted,
      ...("sharedMail" in result && { sharedMail: result.sharedMail }),
    };
  });
  return {
    ...store.auth,
    addAccount: Effect.fnUntraced(function* (
      loginHint?: string,
      services?: ResourceKind[],
      origin?: number,
      sharedMail?: SharedMailAccess,
    ) {
      const check = captureAuthorization(loginHint);
      const result = yield* attempt(() =>
        page.request(
          provider === "gmail" ? "googleSignIn" : "outlookSignIn",
          { loginHint, services, ...(sharedMail && { sharedMail }) },
          origin,
        ),
      ).pipe(
        Effect.mapError((error) =>
          cancelled(error) ? new SignInCancelledError() : requestFailure(error),
        ),
      );
      if (sharedMail && loginHint && result.email !== loginHint.toLowerCase())
        return yield* new OperationFailed({ message: `Choose ${loginHint} when signing in.` });
      return yield* keep(result, check);
    }),
    addDemoAccount: Effect.fnUntraced(function* (mailbox: DemoGmailMailbox | DemoOutlookMailbox) {
      const check = captureAuthorization(mailbox.email);
      const refreshToken = mailbox.refreshTokens.web;
      if (!refreshToken)
        return yield* new OperationFailed({
          message: `${mailbox.email} has no web sign-in yet: run \`pnpm dev:demo --login\`.`,
        });
      const client = yield* relayClient(relayUrl, "cookie");
      const response = yield* client.post(`/v1/dev/${provider}`, { body: json({ refreshToken }) });
      if (response.status < 200 || response.status >= 300)
        return yield* new OperationFailed({
          message: `The relay couldn't sign it in (${response.status}).`,
        });
      const signIn = yield* response.json.pipe(Effect.flatMap(readSignIn));
      return yield* keep(signIn, check);
    }, Effect.scoped),
    cancelSignIn() {},
  };
}

export function webGoogleAuth(host: MailOAuthHost): GoogleAuth {
  return webMailOAuth("gmail", host);
}

export function webMicrosoftAuth(host: MailOAuthHost): MicrosoftAuth {
  const state = backendState<{ available?: Effect.Effect<boolean> }>(() => ({}));
  const check = Effect.gen(function* () {
    const client = yield* relayClient(host.relayUrl, "cookie");
    const response = yield* HttpClient.filterStatusOk(client).get("/v1/me");
    const me = yield* readAvailability(response);
    return me.outlook === true;
  }).pipe(Effect.scoped);
  return {
    ...webMailOAuth("outlook", host),
    available: Effect.fnUntraced(function* () {
      const cache = yield* state;
      if (!cache.available)
        cache.available = yield* Effect.cached(
          check.pipe(
            Effect.catch(() =>
              Effect.sync(() => {
                cache.available = undefined;
                return false;
              }),
            ),
          ),
        );
      return yield* cache.available;
    }),
  };
}
