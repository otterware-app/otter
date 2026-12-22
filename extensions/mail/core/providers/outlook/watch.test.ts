import { answering } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { closeMailbox } from "@otter/runtime/connections/session";
import { GraphError } from "@otter/runtime/connections/graph";
import { renewSubscription } from "./watch.ts";

const graph = vi.hoisted(() => vi.fn());
const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), failure: vi.fn() }));
const kv = vi.hoisted(() => new Map<string, string>());
vi.mock("../../storage/database.ts", () => ({ atomic: <A>(work: A) => work }));
vi.mock("@otter/runtime/connections/graph", async (original) => ({
  ...(await original()),
  askGraph: answering(graph),
}));
vi.mock("@otter/runtime/logger", () => ({ logger }));
vi.mock("@otter/runtime/identity/otter-account", () => ({
  relayRequest: () =>
    Effect.succeed({
      notificationUrl: "https://relay.example.test/push/outlook/me",
      clientState: "state",
    }),
}));
vi.mock("../../storage/mail-store.ts", () => ({
  getKv: (key: string) => Effect.sync(() => kv.get(key) ?? null),
  setKv: (key: string, value: string) => Effect.sync(() => kv.set(key, value)),
}));

const ME = "me@contoso.test";

beforeEach(() => {
  kv.clear();
  graph.mockReset();
  for (const log of Object.values(logger)) log.mockReset();
});
afterEach(() => Effect.runPromise(closeMailbox(ME)));

describe("an Outlook mail subscription Graph can't validate", () => {
  it("polls when Microsoft can't resolve the relay, and subscribes on the next try", async () => {
    graph.mockRejectedValueOnce(
      new GraphError(
        400,
        "InvalidRequest",
        "Failed to resolve domain relay.otterware.app: No such host is known",
      ),
    );
    expect(await Effect.runPromise(renewSubscription(ME))).toBe(false);
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(logger.failure).not.toHaveBeenCalled();
    expect(kv.size).toBe(0);

    graph.mockResolvedValueOnce({ id: "live" });
    expect(await Effect.runPromise(renewSubscription(ME))).toBe(true);
    expect(kv.get(`outlookSubscription:${ME}`)).toContain('"live"');
  });

  it("preserves extra subscription fields when the relay changes", async () => {
    const key = `outlookSubscription:${ME}`;
    kv.set(key, JSON.stringify({ id: "old", notificationUrl: "old", expiration: 0, extra: true }));
    graph.mockResolvedValueOnce({ id: "live" });
    expect(await Effect.runPromise(renewSubscription(ME))).toBe(true);
    expect(JSON.parse(kv.get(key)!)).toMatchObject({ id: "live", extra: true });
  });

  it("still reports any other refusal", async () => {
    graph.mockRejectedValueOnce(
      new GraphError(400, "InvalidRequest", "Subscription validation request failed."),
    );
    expect(await Effect.runPromise(renewSubscription(ME))).toBe(false);
    expect(logger.failure).toHaveBeenCalledOnce();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
