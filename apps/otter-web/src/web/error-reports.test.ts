import { afterEach, expect, it, vi } from "@effect/vitest";
import { init } from "@sentry/browser";
import { getClient, getCurrentScope, type Event } from "@sentry/core";
import * as Effect from "effect/Effect";
import * as ErrorReporter from "effect/ErrorReporter";
import { ProviderOffline } from "@otter/contracts/failures";
import { effectReports } from "@otter/shared/effect-reports";
import { errorReportOptions, reportLog, SENTRY_DSN } from "@otter/shared/error-reports";

afterEach(async () => {
  await getClient()?.close();
  getCurrentScope().setClient(undefined);
  vi.resetModules();
  vi.unstubAllGlobals();
});

it.effect("forwards scrubbed Effect transactions and one report per error to the page", () =>
  Effect.gen(function* () {
    vi.stubGlobal("__ERROR_REPORTS__", true);
    const { startWorkerReports } = yield* Effect.promise(() => import("./error-reports"));
    const events: Event[] = [];
    const client = startWorkerReports((event) => events.push(structuredClone(event)))!;
    client.getOptions().tracesSampler = () => 1;
    const error = new ProviderOffline({ message: "test-private@example.com" });
    const message = "Failed to fetch https://example.com/mail?token=test-private";
    yield* Effect.fail(error).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() =>
          reportLog("error", "sync", message, { error: failure, tags: { provider: "gmail" } }),
        ),
      ),
      Effect.tapCause(ErrorReporter.report),
      Effect.withSpan("mail.sync", {
        attributes: {
          "sentry.op": "mail.sync",
          subject: "test-private subject",
          filename: "test-private.pdf",
        },
      }),
      Effect.ignore,
      Effect.provide(effectReports),
    );
    yield* Effect.promise(() => client.flush());
    expect(events).toHaveLength(2);
    const transaction = events.find((event) => event.type === "transaction");
    const traceId = transaction?.contexts?.trace?.trace_id;
    expect(events.find((event) => event.level === "warning")).toMatchObject({
      message: "ProviderOffline",
      fingerprint: expect.arrayContaining(["ProviderOffline", "provider:gmail"]),
      tags: { provider: "gmail" },
      contexts: { trace: { trace_id: traceId } },
    });
    expect(transaction).toMatchObject({
      transaction: "mail.sync",
      contexts: { trace: { trace_id: expect.any(String) } },
      sdkProcessingMetadata: {
        dynamicSamplingContext: { trace_id: traceId },
      },
    });
    expect(JSON.stringify(events)).not.toContain("test-private");
  }),
);

it.each([true, false])(
  "keeps worker reports in the hosting tab with initial consent %s",
  async (enabled) => {
    const { webConsent } = await import("./error-reports");
    const { hostWorker } = await import("./worker-host");
    const worker = Object.assign(new EventTarget(), {
      onerror: null,
      onmessage: null,
      onmessageerror: null,
      terminate: vi.fn(),
      postMessage: vi.fn(),
    });
    const deliver = vi.fn();
    const host = hostWorker(worker, "host", deliver, vi.fn());
    const report = (message: string) =>
      worker.dispatchEvent(
        new MessageEvent("message", { data: { type: "report", event: { message } } }),
      );
    report("startup");
    const sent: unknown[] = [];
    const page = init({
      ...errorReportOptions({
        dsn: SENTRY_DSN.web,
        version: "1",
        environment: "test",
        allowed: webConsent.allowed,
      }),
      defaultIntegrations: false,
      transport: () => ({
        async send([, items]) {
          for (const [, event] of items) sent.push(event);
          return {};
        },
        flush: async () => true,
      }),
    })!;
    webConsent.set(enabled);
    report("before change");
    await page.flush();
    webConsent.set(!enabled);
    report("after change");
    await page.flush();
    expect(sent).toMatchObject(
      enabled
        ? [{ message: "startup" }, { message: "before change" }]
        : [{ message: "after change" }],
    );
    expect(deliver).not.toHaveBeenCalled();
    host.close();
  },
);

it("does not start a reporting client when reports are disabled in the build", async () => {
  vi.stubGlobal("__ERROR_REPORTS__", false);
  const { startWorkerReports } = await import("./error-reports");
  startWorkerReports(vi.fn());
  expect(getClient()).toBeUndefined();
});
