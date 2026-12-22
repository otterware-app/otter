import * as Effect from "effect/Effect";
import * as Data from "effect/Data";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import { type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { type Env, type App } from "./env.ts";

export class Refused extends Data.TaggedError("Refused")<{
  status: ContentfulStatusCode;
  message?: string;
}> {}
export function respond<A>(work: Effect.Effect<A, Error | Refused>) {
  return Effect.runPromise(
    work.pipe(
      Effect.catchTag("Refused", ({ status, message }) =>
        Effect.fail(new HTTPException(status, { message })),
      ),
    ),
  );
}

export const hub = (env: Env, userId: string) => env.USER_HUB.get(env.USER_HUB.idFromName(userId));

// The field and why, never what it held: a client reports the refusal, so it says what to fix.
export const rejectInvalid = (result: { success: boolean; error?: z.core.$ZodError }) => {
  if (result.success) return;
  const issue = result.error?.issues[0];
  throw new HTTPException(400, {
    message: issue
      ? `Invalid request: ${issue.path.map(String).join(".") || "body"} (${issue.code}).`
      : "Invalid request.",
  });
};

export const mailbox = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .pipe(z.email());

/** Everywhere but the demo's local relay, these routes don't exist. */
export const demoOnly: MiddlewareHandler<App> = (c, next) => {
  if (c.env.DEV_DEMO !== "true") throw new HTTPException(404, { message: "Not found." });
  return next();
};

export const mailServer = z.object({
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65535),
  security: z.enum(["tls", "starttls"]),
});
