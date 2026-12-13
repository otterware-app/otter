import type { ErrorReportsConfig } from "@otter/contracts/support";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { followReportConfig, followState } from "./follow-state.ts";

type Listener = (config: ErrorReportsConfig) => void;

let notify: Listener;
const off = vi.fn();
const read = vi.fn<() => Promise<ErrorReportsConfig>>();
vi.mock("./bridge.ts", () => ({
  listen(name: string, update: Listener) {
    expect(name).toBe("errorReports:changed");
    notify = update;
    return off;
  },
  ipc: (name: string) => {
    expect(name).toBe("errorReports:config");
    return read();
  },
}));

const enabled = { enabled: true, available: true, user: { id: "local" }, reportId: "test" };
const disabled = { ...enabled, enabled: false };

beforeEach(() => {
  off.mockClear();
  read.mockReset().mockResolvedValue(enabled);
});

it("keeps a newer opt-out when an older settings snapshot arrives late", async () => {
  const update = vi.fn();
  const stop = followReportConfig(update);
  notify(disabled);
  await Promise.resolve();
  expect(update.mock.calls).toEqual([[disabled]]);
  stop();
});

it("stops a pending snapshot and queued events with one unsubscribe", async () => {
  const update = vi.fn();
  const stop = followReportConfig(update);
  stop();
  stop();
  notify(disabled);
  await Promise.resolve();
  expect(off).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();
});

it("reports a failed snapshot and keeps following changes", async () => {
  const error = new Error("offline");
  read.mockRejectedValueOnce(error);
  const update = vi.fn();
  const failed = vi.fn();
  const stop = followState("errorReports:changed", read, update, failed);
  await Promise.resolve();
  expect(failed).toHaveBeenCalledWith(error);
  notify(disabled);
  expect(update.mock.calls).toEqual([[disabled]]);
  stop();
});

it("delivers the initial snapshot and subsequent changes in order", async () => {
  const update = vi.fn();
  const stop = followReportConfig(update);
  await Promise.resolve();
  notify(disabled);
  expect(update.mock.calls).toEqual([[enabled], [disabled]]);
  stop();
});
