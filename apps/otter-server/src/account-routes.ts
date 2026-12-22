import * as S from "effect/Schema";
import { respond, Refused } from "./route-input.ts";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { Hono } from "hono";
import type { App } from "./env.ts";

import {
  type AccountingSessionResponse,
  type DriveSessionResponse,
  type MeResponse,
} from "@otter/contracts/relay";
import { accountFlags } from "./account-flags.ts";
import * as outlook from "./outlook.ts";
export const accountRoutes = new Hono<App>();

accountRoutes.get("/me", (c) => {
  const env = c.env;
  return c.json({
    user: c.var.session.user,
    pushTopic: env.PUSH_TOPIC,
    outlook: outlook.configured(env),
    ...accountFlags(env.OTTER_ACCOUNT_FLAGS, c.var.session.user.email),
  } satisfies MeResponse);
});

const readSession = S.decodeUnknownEffect(S.Struct({ token: S.String, expiresAt: S.Finite }));
const suiteSession = Effect.fnUntraced(function* (origin: string, name: string, token: string) {
  const response = yield* attempt((signal) =>
    fetch(`${origin}/api/auth/suite-session`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
      redirect: "manual",
      signal,
    }),
  ).pipe(
    Effect.timeout(15000),
    Effect.mapError(
      () => new Refused({ status: 502, message: `${name} is unavailable. Try again.` }),
    ),
  );
  if (!response.ok)
    return yield* new Refused({
      status: 502,
      message: `${name} didn't accept this Otter session (${response.status}).`,
    });
  const value = yield* attempt(() => response.json());
  return yield* readSession(value);
});

accountRoutes.post("/drive/session", (c) =>
  respond(
    c,
    Effect.gen(function* () {
      return c.json(
        (yield* suiteSession(
          c.env.DRIVE_ORIGIN,
          "Otter Drive",
          c.var.session.token,
        )) satisfies DriveSessionResponse,
      );
    }),
  ),
);

accountRoutes.post("/accounting/session", (c) =>
  respond(
    c,
    Effect.gen(function* () {
      return c.json(
        (yield* suiteSession(
          c.env.ACCOUNTING_ORIGIN,
          "Otter Accounting",
          c.var.session.token,
        )) satisfies AccountingSessionResponse,
      );
    }),
  ),
);
