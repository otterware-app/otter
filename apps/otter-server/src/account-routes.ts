import { Hono } from "hono";
import type { App } from "./env.ts";
import { HTTPException } from "hono/http-exception";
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

/**
 * Another Otter module's session for this Otter session, from the module's `suite-session`: it
 * checks the token with Otter Accounts, so the apps reach it as the account they're signed in
 * to, with no sign-in of its own. A module refusing isn't a 401: that would sign the app out of
 * Otter.
 */
async function suiteSession(origin: string, name: string, token: string) {
  const response = await fetch(`${origin}/api/auth/suite-session`, {
    method: "POST",
    // Better Auth refuses a POST without a JSON body (415).
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    throw new HTTPException(502, { message: `${name} is unavailable. Try again.` });
  });
  if (!response.ok)
    throw new HTTPException(502, {
      message: `${name} didn't accept this Otter session (${response.status}).`,
    });
  const { token: session, expiresAt } = (await response.json()) as DriveSessionResponse;
  return { token: session, expiresAt };
}

accountRoutes.post("/drive/session", async (c) =>
  c.json(
    (await suiteSession(
      c.env.DRIVE_ORIGIN,
      "Otter Drive",
      c.var.session.token,
    )) satisfies DriveSessionResponse,
  ),
);

accountRoutes.post("/accounting/session", async (c) =>
  c.json(
    (await suiteSession(
      c.env.ACCOUNTING_ORIGIN,
      "Otter Accounting",
      c.var.session.token,
    )) satisfies AccountingSessionResponse,
  ),
);
