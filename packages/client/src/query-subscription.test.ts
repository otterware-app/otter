import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vite-plus/test";

import { shareQuerySubscription } from "./query-subscription.ts";

it("shares an event source only within one client and releases it after its last observer", () => {
  const first = new QueryClient();
  const second = new QueryClient();
  const stop = vi.fn();
  const start = vi.fn((client: QueryClient) => () => stop(client));
  const observe = shareQuerySubscription(start);
  const a = observe(first);
  const b = observe(first);
  const c = observe(second);
  expect(start).toHaveBeenCalledTimes(2);
  a();
  a();
  expect(stop).not.toHaveBeenCalled();
  c();
  expect(stop).toHaveBeenCalledExactlyOnceWith(second);
  b();
  expect(stop).toHaveBeenLastCalledWith(first);
  const next = observe(first);
  b();
  expect(stop).toHaveBeenCalledTimes(2);
  next();
  expect(start).toHaveBeenCalledTimes(3);
  expect(stop).toHaveBeenCalledTimes(3);
});

it("allows a clean restart when the event source fails to start or stop", () => {
  const client = new QueryClient();
  const start = vi
    .fn(() => () => {})
    .mockImplementationOnce(() => {
      throw new Error("offline");
    })
    .mockImplementationOnce(() => () => {
      throw new Error("already closed");
    });
  const observe = shareQuerySubscription(start);
  expect(() => observe(client)).toThrow("offline");
  const release = observe(client);
  expect(release).toThrow("already closed");
  expect(() => observe(client)()).not.toThrow();
  expect(start).toHaveBeenCalledTimes(3);
});
