// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, expect, it, vi } from "vite-plus/test";
import { host } from "@otter/client/host";
import { HomeView } from "./home-view";
import { startClient } from "./client-host";

vi.mock("@otter/extension-mail/client/hooks", () => ({
  useAccounts: () => ({ data: [], isLoading: false }),
}));
vi.mock("./onboarding/setup", () => ({ SetupFlow: () => <h1>Setup</h1> }));
vi.mock("./extensions/builtins", () => ({ EXTENSIONS: [] }));
vi.mock("./extensions/registry", async (original) => ({
  ...(await original<typeof import("./extensions/registry")>()),
  agentContribution: () => ({ Icon: () => <svg /> }),
}));
vi.mock("./usage", () => ({ usageTransport: undefined, usageSnapshot: vi.fn() }));
vi.mock("@otter/client/usage", () => ({ startUsage: vi.fn(), startHeartbeat: vi.fn() }));
vi.mock("@otter/client/otter-account", () => ({ startAccountFlags: vi.fn() }));
vi.mock("@otter/client/preferences", async (original) => ({
  ...(await original<typeof import("@otter/client/preferences")>()),
  loadSyncedPreferences: async () => {},
  onSyncedPreferenceArrival: vi.fn(),
}));
vi.mock("@otter/extension-agents/client/chat-store", () => ({ startChats: vi.fn() }));
vi.mock("@otter/extension-agents/ui/web-presence", () => ({ startWebPresence: vi.fn() }));
vi.mock("./browser-host", () => ({ startBrowserUI: vi.fn() }));

vi.hoisted(() => {
  vi.stubGlobal("desktopBridge", { platform: "web", features: {} });
});

afterEach(cleanup);
afterAll(() => vi.unstubAllGlobals());

it("shows setup on the first render when there are no mailboxes", () => {
  render(<HomeView />);
  expect(screen.getByRole("heading").textContent).toBe("Setup");
});

it("can render a notification icon as soon as the client starts", async () => {
  await startClient();
  expect(host().agentMark("helper")).toContain("<svg");
});
