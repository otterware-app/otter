import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  adjacentStep,
  getSavedStep,
  getSetupStage,
  initialStep,
  setupProgress,
  startSetup,
} from "./onboarding";

vi.mock("@otter/ui/components/toast", () => ({ toast: { close: vi.fn(), info: vi.fn() } }));

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    setItem: (key: string, value: string) => values.set(key, value),
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => values.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("resumes a saved step and omits unavailable usage prompts in either direction", () => {
  expect(initialStep(null, null, false)).toBe("welcome");
  expect(initialStep("setup", "look", true)).toBe("look");
  expect(initialStep("setup", "unknown", true)).toBe("welcome");
  expect(initialStep("done", "keys", true)).toBe("mailbox");
  expect(initialStep("setup", "usage", false)).toBe("mailbox");
  expect(adjacentStep("welcome", 1, false)).toBe("mailbox");
  expect(adjacentStep("mailbox", -1, false)).toBe("welcome");
  expect(adjacentStep("mailbox", -1, true)).toBe("usage");
  expect(adjacentStep("keys", 1, true)).toBe("done");
});

it("persists the current step until setup is skipped and clears the checkpoint", () => {
  const welcome = setupProgress("welcome");
  expect(welcome.enter()).toBe(true);
  expect(getSetupStage()).toBe("setup");
  welcome.go("mailbox");
  expect(getSavedStep()).toBe("mailbox");
  expect(setupProgress("mailbox").finish()).toBe(true);
  expect(getSetupStage()).toBe("done");
  expect(getSavedStep()).toBeNull();
  welcome.go("usage");
  expect(welcome.enter()).toBe(false);
  expect(getSavedStep()).toBeNull();
});

it("a late response cannot advance an earlier visit to the same step", () => {
  startSetup("usage");
  const old = setupProgress("usage");
  old.go("mailbox");
  setupProgress("mailbox").go("usage");
  old.go("mailbox");
  expect(getSavedStep()).toBe("usage");
  expect(old.finish()).toBe(false);
  expect(getSetupStage()).toBe("setup");
});

it("restarting on the same step cancels callbacks from the prior run", () => {
  startSetup("usage");
  const old = setupProgress("usage");
  startSetup("usage");
  expect(old.finish(true)).toBe(false);
  old.go("mailbox");
  expect(getSavedStep()).toBe("usage");
  setupProgress("usage").go("mailbox");
  expect(getSavedStep()).toBe("mailbox");
  startSetup();
  expect(getSavedStep()).toBeNull();
});

it("does not reopen setup when another window finishes before the effect mounts", () => {
  startSetup("mailbox");
  const pending = setupProgress("mailbox");
  localStorage.setItem("otter:onboarding", "done");
  localStorage.removeItem("otter:onboarding:step");
  expect(pending.enter()).toBe(false);
  expect(getSetupStage()).toBe("done");
});
