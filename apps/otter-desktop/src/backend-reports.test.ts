import { afterEach, expect, it, vi } from "@effect/vitest";
import { ProviderRefused, withCause } from "@otter/contracts/failures";
import { effectReports, relayTraceHeaders } from "@otter/shared/effect-reports";
import { errorReportOptions, reportLog, SENTRY_DSN } from "@otter/shared/error-reports";
import * as Sentry from "@sentry/electron/utility";
import * as Effect from "effect/Effect";

afterEach(async () => {
  await Sentry.close();
  Reflect.deleteProperty(process, "parentPort");
});

it.effect(
  "uses the utility process client for independent traces, logs and one grouped failure",
  () =>
    Effect.gen(function* () {
      Object.defineProperty(process, "parentPort", {
        configurable: true,
        value: { on: vi.fn(), postMessage: vi.fn() },
      });
      const sent: unknown[] = [];
      Sentry.init({
        ...errorReportOptions({
          dsn: SENTRY_DSN.desktop,
          version: "test",
          environment: "test",
          tracesSampleRate: 1,
        }),
        orgId: "4512364656459776",
        defaultIntegrations: false,
        transport: () => ({
          async send([, items]) {
            for (const [, event] of items) sent.push(event);
            return {};
          },
          flush: async () => true,
        }),
      });
      const client = Sentry.getClient();
      const failure = withCause(
        new ProviderRefused({ message: "private-fixture subject", code: "private-fixture-token" }),
        new Error("private-fixture.pdf"),
      );
      const request = Effect.fn("relay.request")(function* () {
        yield* Effect.yieldNow;
        yield* Effect.annotateCurrentSpan("filename", "private-fixture.pdf");
        return relayTraceHeaders();
      });
      const headers = yield* Effect.gen(function* () {
        yield* Effect.logInfo("Refreshing mailbox");
        const outgoing = yield* request();
        reportLog("error", "sync", "private-fixture@example.test", {
          error: failure,
          tags: { provider: "gmail" },
        });
        yield* Effect.fail(failure).pipe(Effect.withErrorReporting, Effect.ignore);
        return outgoing;
      }).pipe(Effect.withSpan("mail.sync"), Effect.provide(effectReports));
      const next = yield* request().pipe(Effect.provide(effectReports));
      expect(Sentry.getClient()).toBe(client);
      yield* Effect.promise(() => Sentry.flush());
      const [trace, parent] = headers!["sentry-trace"].split("-");
      expect(headers?.baggage).toContain("sentry-org_id=4512364656459776");
      expect(next?.["sentry-trace"].split("-")[0]).not.toBe(trace);
      expect(sent).toHaveLength(3);
      expect(sent).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            transaction: "mail.sync",
            spans: [
              expect.objectContaining({
                description: "relay.request",
                trace_id: trace,
                span_id: parent,
              }),
            ],
          }),
          expect.objectContaining({
            message: "ProviderRefused",
            fingerprint: ["ProviderRefused", "scope:sync", "provider:gmail"],
            level: "error",
            tags: expect.objectContaining({ provider: "gmail", scope: "sync" }),
            breadcrumbs: expect.arrayContaining([
              expect.objectContaining({ message: "Refreshing mailbox" }),
            ]),
          }),
        ]),
      );
      expect(JSON.stringify(sent)).not.toContain("private-fixture");
    }),
);
