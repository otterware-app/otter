import type { CloudflareOptions } from "@sentry/cloudflare";
import * as Effect from "effect/Effect";

import { effectReports } from "@otter/shared/effect-reports";
import { errorReportOptions, SENTRY_DSN } from "@otter/shared/error-reports";

import type { Env } from "./env.ts";

export function errorReports(env: Pick<Env, "LOCAL" | "CF_VERSION_METADATA">): CloudflareOptions {
  return {
    ...errorReportOptions({
      dsn: env.LOCAL === "true" ? "" : SENTRY_DSN.relay,
      version: "relay",
      release: `otter-mail-relay@${env.CF_VERSION_METADATA?.id ?? "local"}`,
      environment: "production",
    }),
    strictTraceContinuation: true,
    rpcTracePropagationBindings: ["USER_HUB", "NOTIFICATION_MAILBOX"],
  };
}

export function runRelay<A, E>(work: Effect.Effect<A, E>, options?: { signal: AbortSignal }) {
  return Effect.runPromise(Effect.provide(work, effectReports), options);
}
