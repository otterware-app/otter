import type { ErrorReportsConfig } from "@otter/contracts/support";
import * as Sentry from "@sentry/react-native";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { followPhoneReports, startPhoneReports } from "./error-reports.ts";

const send = vi.fn();
let notify: (config: ErrorReportsConfig) => void;

vi.mock("expo-constants", () => ({
  default: { expoConfig: { version: "2.3.4", ios: { buildNumber: "52" } } },
}));
vi.mock("@sentry/react-native", () => ({
  init: vi.fn(),
  getClient: () => ({ sendEvent: send }),
  setUser: vi.fn(),
  setContext: vi.fn(),
  expoRouterIntegration: () => ({}),
}));
vi.mock("@otter/client/follow-state", () => ({
  followReportConfig(update: typeof notify) {
    notify = update;
    return vi.fn();
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("leaves reporting uninitialized in local builds, demos and fake releases", () => {
  vi.stubGlobal("__DEV__", true);
  vi.stubEnv("EXPO_PUBLIC_OTTER_ERROR_REPORTS", "0");
  expect(startPhoneReports("agents", { fake: false })).toBe(false);
  vi.stubEnv("EXPO_PUBLIC_OTTER_ERROR_REPORTS", "1");
  expect(startPhoneReports("mail", { fake: false, demo: true })).toBe(false);
  vi.stubGlobal("__DEV__", false);
  expect(startPhoneReports("agents", { fake: true })).toBe(false);
  expect(Sentry.init).not.toHaveBeenCalled();
});

it.each(["agents", "mail"] as const)(
  "identifies the %s build and never captures the screen",
  (app) => {
    vi.stubGlobal("__DEV__", false);
    startPhoneReports(app, { fake: false });
    expect(Sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({
        release: `otter-${app}-ios@2.3.4+52`,
        dist: "52",
        attachScreenshot: false,
        attachViewHierarchy: false,
        replaysSessionSampleRate: 0,
        replaysOnErrorSampleRate: 0,
      }),
    );
  },
);

it("drops startup events after opt-out and follows later consent changes", () => {
  vi.stubGlobal("__DEV__", false);
  const gate = startPhoneReports("mail", { fake: false });
  if (!gate) throw new Error("Missing consent gate");
  const config = { enabled: false, available: true, user: { id: "local" }, reportId: "test" };
  expect(gate.allowed({ message: "startup" })).toBe(false);
  const off = followPhoneReports(gate);
  notify(config);
  expect(Sentry.setUser).toHaveBeenCalledWith(config.user);
  expect(Sentry.setContext).toHaveBeenCalledWith("install", { reportId: "test" });
  expect(gate.allowed({ message: "disabled" })).toBe(false);
  notify({ ...config, enabled: true });
  expect(send).not.toHaveBeenCalled();
  expect(gate.allowed({ message: "enabled" })).toBe(true);
  notify(config);
  expect(gate.allowed({ message: "disabled again" })).toBe(false);
  off();
});
