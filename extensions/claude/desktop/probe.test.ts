import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { agentActivity } from "@otter/core/extension-kit";
import { claudeVersion } from "./probe.ts";
import { CLAUDE_DEFAULTS } from "./settings.ts";

const run = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for("nodejs.util.promisify.custom")]: run }),
}));
vi.mock("@otter/otter-desktop/extension-kit", () => ({}));

let activity: ReturnType<typeof agentActivity>;
beforeEach(() => {
  activity = agentActivity();
  run.mockReset();
});
afterEach(() => activity.close());

it.each([
  { signal: "SIGTERM", killed: true },
  { signal: "SIGKILL" },
  { signal: "SIGHUP" },
  { code: "ETXTBSY" },
  { code: "EAGAIN" },
])("recovers from an interrupted or busy Claude version check (%j)", async (failure) => {
  run
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({ stdout: "2.1.3 (Claude Code)", stderr: "" });
  await expect(Effect.runPromise(claudeVersion(CLAUDE_DEFAULTS, activity))).resolves.toBe("2.1.3");
  expect(run).toHaveBeenCalledTimes(2);
});

it.each([{ code: "ENOENT" }, { code: "EACCES" }, { code: 1 }, { signal: "SIGSEGV" }])(
  "preserves a failed launch without retrying (%j)",
  async (failure) => {
    run.mockRejectedValue(failure);
    await expect(Effect.runPromise(claudeVersion(CLAUDE_DEFAULTS, activity))).rejects.toBe(failure);
    expect(run).toHaveBeenCalledTimes(1);
  },
);

it("reports the second failure even when it also looks transient", async () => {
  run.mockRejectedValueOnce({ code: "EAGAIN" }).mockRejectedValue({ signal: "SIGTERM" });
  await expect(Effect.runPromise(claudeVersion(CLAUDE_DEFAULTS, activity))).rejects.toMatchObject({
    signal: "SIGTERM",
  });
  expect(run).toHaveBeenCalledTimes(2);
});

it("doesn't relaunch Claude after shutdown during the retry delay", async () => {
  run.mockRejectedValue({ signal: "SIGTERM" });
  const result = Effect.runPromise(claudeVersion(CLAUDE_DEFAULTS, activity));
  await Promise.resolve();
  activity.close();
  await expect(result).rejects.toMatchObject({ signal: "SIGTERM" });
  expect(run).toHaveBeenCalledTimes(1);
});
