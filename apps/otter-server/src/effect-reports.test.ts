import { expect, it } from "@effect/vitest";
import { ProviderRefused, ProviderSignedOut } from "@otter/contracts/failures";
import * as Sentry from "@sentry/cloudflare";
import * as Effect from "effect/Effect";
import { errorReports, runRelay } from "./error-reports.ts";
import { renewWatch } from "./incoming.ts";

const trace = "11223344556677889900aabbccddeeff";
const parent = "0123456789abcdef";

function request(work: Effect.Effect<void>, baggage: string, local = false) {
  return Effect.promise(async () => {
    const transactions: unknown[] = [];
    const errors: unknown[] = [];
    const pending: Promise<unknown>[] = [];
    const options: Sentry.CloudflareOptions = {
      ...errorReports({ LOCAL: String(local) }),
      cacheClient: false,
      tracesSampler: () => 1,
      transport: () => ({
        async send([, items]) {
          for (const [header, event] of items) {
            if (header.type === "transaction") transactions.push(event);
            if (header.type === "event") errors.push(event);
          }
          return {};
        },
        async flush() {
          return true;
        },
      }),
    };
    const worker = Sentry.withSentry(() => options, {
      async fetch(_request: Request, _env: unknown, _ctx: Pick<ExecutionContext, "waitUntil">) {
        await runRelay(work);
        return new Response(null, { status: 204 });
      },
    });
    const req = new Request(
      "https://relay.test/v1/accounts/private-fixture%40example.org?code=fixture-secret",
      {
        headers: { "sentry-trace": `${trace}-${parent}-1`, baggage },
      },
    );
    await worker.fetch(req, {}, { waitUntil: (task) => pending.push(task) });
    await Promise.all(pending);
    return { transactions, errors };
  });
}

const otter = "sentry-org_id=4512364656459776";

it.effect("keeps Effect spans and failures on the requesting app's Cloudflare trace", () =>
  Effect.gen(function* () {
    const renewal = renewWatch(
      {
        provider: "gmail",
        user_id: "owner",
        email: "private-fixture@example.org",
        generation: "1",
        credential: "fixture-secret",
        status: "ready",
        updated_at: 0,
      },
      { provider: "gmail" },
      Effect.fail(
        new ProviderRefused({ message: "private-fixture subject", code: "fixture-secret" }),
      ),
    );
    const sent = yield* request(renewal.pipe(Effect.withErrorReporting, Effect.ignore), otter);
    expect(sent.transactions).toMatchObject([
      {
        contexts: { trace: { trace_id: trace, parent_span_id: parent } },
        spans: expect.arrayContaining([
          expect.objectContaining({ description: "watch.renew", trace_id: trace }),
        ]),
      },
    ]);
    expect(sent.errors).toMatchObject([
      {
        contexts: { trace: { trace_id: trace } },
        fingerprint: expect.arrayContaining(["ProviderRefused"]),
      },
    ]);
    expect(JSON.stringify(sent)).not.toMatch(/private-fixture|fixture-secret/);
  }),
);

it.effect.each(["", "sentry-org_id=42"])(
  "starts a fresh trace for untrusted baggage %s",
  (baggage) =>
    Effect.gen(function* () {
      const sent = yield* request(Effect.void, baggage);
      expect(sent.transactions).toHaveLength(1);
      expect(JSON.stringify(sent)).not.toContain(trace);
    }),
);

it.effect("keeps local relay telemetry off even when a sampled trace arrives", () =>
  Effect.gen(function* () {
    const failure = Effect.fail(new ProviderSignedOut({ message: "private-fixture token" }));
    const sent = yield* request(
      failure.pipe(Effect.withSpan("local"), Effect.withErrorReporting, Effect.ignore),
      otter,
      true,
    );
    expect(sent).toEqual({ transactions: [], errors: [] });
  }),
);
