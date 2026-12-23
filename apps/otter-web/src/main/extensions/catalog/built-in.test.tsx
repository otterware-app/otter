import { testPort } from "@otter/client/testing";
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { defineExtension } from "@otterware/sdk";
import type { CatalogEntry } from "@otterware/sdk/host";
import { setLab } from "@otter/client/flags";
import { setHost } from "@otter/client/host";
import { setExtensionEnabled, setFeatureEnabled, setModuleVisible } from "@otter/client/modules";
import { CatalogContext } from "./state";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));

let CatalogSettings: typeof import("./settings").CatalogSettings;
const storage = new Map<string, string>();
beforeAll(async () => {
  vi.stubGlobal("desktopBridge", {
    platform: "web",
    features: { browser: false, translation: true },
    rpc: testPort(async () => undefined),
    on: () => () => {},
  });
  setHost({
    storage: {
      get: (key) => storage.get(key) ?? null,
      set: (key, value) => void storage.set(key, value),
    },
    focused: () => true,
    onFocusChange: () => () => {},
    onLeave: () => () => {},
    notice: () => () => {},
    agentMark: () => undefined,
    releaseTrack: () => "dev",
  });
  ({ CatalogSettings } = await import("./settings"));
}, 60000);
beforeEach(() => {
  storage.clear();
  navigate.mockClear();
});
afterEach(cleanup);
afterAll(() => vi.unstubAllGlobals());

const signedOut = {
  owner: null,
  email: undefined,
  snapshot: undefined,
  loading: false,
  error: null,
  refresh: vi.fn(),
};
const discover: CatalogEntry = {
  id: "studio.notes",
  source: "directory",
  installed: null,
  latest: {
    version: "1.0.0",
    sha256: "a".repeat(64),
    otter: defineExtension({
      apiVersion: 1,
      id: "studio.notes",
      name: "Notes",
      description: "Save notes to a shared notebook.",
      dataUse: "Stored on this device.",
      permissions: ["storage.local"],
      platforms: ["web"],
      contributes: {
        connectionProviders: [{ id: "list", title: "Notebook" }],
        commands: [{ id: "add", title: "Capture an idea", action: "create" }],
      },
    }),
  },
};
const signedInAccount = {
  ...signedOut,
  owner: "copy",
  snapshot: { owner: "copy", revision: 1, developerMode: false, entries: [discover] },
};

function Directory({
  id,
  signedIn = false,
  account = signedIn ? signedInAccount : signedOut,
}: {
  id?: string;
  signedIn?: boolean;
  account?: typeof signedInAccount | typeof signedOut;
}) {
  const [item, select] = useState(id);
  return (
    <CatalogContext.Provider value={account}>
      <CatalogSettings item={item} onSelect={select} />
    </CatalogContext.Provider>
  );
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

it("shows only eligible built-ins while signed out and can find the owner of an agent tool", () => {
  render(<Directory />);
  expect(screen.getByText("Sign in to your Otter account to add extensions.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Built in" })).toBeTruthy();
  for (const name of ["Claude", "Codex", "Browser", "Otter Accounting"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
  fireEvent.change(screen.getByRole("textbox", { name: "Search extensions" }), {
    target: { value: "read an event" },
  });
  expect(screen.queryByRole("button", { name: "Mail" })).toBeNull();
  click("Calendar");
  expect(screen.getByText("Data use")).toBeTruthy();
  expect(screen.getByText(/List events · Read an event/)).toBeTruthy();
  expect(screen.queryByText(/Answer an invitation/)).toBeNull();
  click("Show 3 more");
  expect(screen.getByText(/Answer an invitation/)).toBeTruthy();
  click("Show less");
  expect(screen.queryByText(/Answer an invitation/)).toBeNull();
  expect(screen.getAllByText("Calendar invites")).toHaveLength(1);
  click("Calendar settings");
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({ params: { pane: "calendar" } }),
  );
  click("Show or hide Calendar in the sidebar");
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({ params: { pane: "modules" }, search: { target: "module-calendar" } }),
  );
  act(() => setFeatureEnabled("calendar-invites", false));
  expect(screen.getByText("Off")).toBeTruthy();
  click(/Turn .*invites on or off/i);
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({ params: { pane: "mail" }, search: { target: "calendar-invites" } }),
  );
  click("All extensions");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Search extensions" }).value).toBe(
    "read an event",
  );
  expect(screen.queryByRole("button", { name: "Mail" })).toBeNull();
  click("Clear search");
  expect(screen.getByRole("button", { name: "Mail" })).toBeTruthy();
});

it("distinguishes a hidden module from the switch for its account service", () => {
  setModuleVisible("drive", false);
  const { rerender } = render(<Directory />);
  click(/Otter Drive/);
  expect(screen.getByText("Hidden")).toBeTruthy();
  expect(screen.getByText("Save to Otter Drive")).toBeTruthy();
  click("Sign in to manage Otter Drive");
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({ params: { pane: "accounts", item: "otter" } }),
  );
  rerender(<Directory signedIn />);
  click("Turn Otter Drive on or off");
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      params: { pane: "accounts", item: "otter" },
      search: { target: "otter-services" },
    }),
  );
  act(() => setExtensionEnabled("otter-drive", false));
  expect(screen.queryByRole("button", { name: "Drive settings" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Show or hide Drive in the sidebar" })).toBeNull();
  expect(screen.getByRole("button", { name: "Turn Otter Drive on or off" })).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
});

it("exposes opt-in controls through Modules and drops the package when its Lab closes", () => {
  setLab("modules:accounting", true);
  render(<Directory id="otter-accounting" />);
  expect(screen.queryByRole("button", { name: "Accounting settings" })).toBeNull();
  click("Turn Accounting on or off");
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      params: { pane: "modules" },
      search: { target: "module-accounting" },
    }),
  );
  act(() => setModuleVisible("accounting", true));
  expect(screen.getByRole("button", { name: "Accounting settings" })).toBeTruthy();
  act(() => setLab("modules:accounting", false));
  expect(screen.getByRole("heading", { name: "Built in" })).toBeTruthy();
  expect(screen.queryByText("Otter Accounting")).toBeNull();
});

it("points services and agent types to their existing controls", () => {
  const { rerender } = render(<Directory id="todoist" />);
  click("Manage or turn off Todoist");
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({ params: { pane: "accounts", item: "todoist" } }),
  );
  click("All extensions");
  click("Hermes");
  click("Sign in to manage agents");
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({ params: { pane: "agents" } }),
  );
  rerender(<Directory signedIn />);
  click("Add, configure or turn off agents");
  expect(navigate).toHaveBeenLastCalledWith(
    expect.objectContaining({ params: { pane: "agents" } }),
  );
  expect(screen.queryByRole("switch")).toBeNull();
});

it("shows one collection at a time and finds both installed actions and built-ins by name", () => {
  render(<Directory signedIn />);
  expect(screen.getByRole("heading", { name: "Discover" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Otter Drive" })).toBeNull();
  click("Built in");
  expect(screen.getByRole("button", { name: "Otter Drive" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
  const search = screen.getByRole("textbox", { name: "Search extensions" });
  fireEvent.change(search, { target: { value: "capture an idea" } });
  expect(screen.getByRole("button", { name: "Install" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Built in" })).toBeNull();
  fireEvent.change(search, { target: { value: "Save to Otter Drive" } });
  expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
  expect(screen.getByRole("button", { name: "Otter Drive" })).toBeTruthy();
});

it("finds a tool by words from the package and action, then opens the owner with Enter", () => {
  render(<Directory signedIn />);
  const input = screen.getByRole("textbox", { name: "Search extensions" });
  fireEvent.change(input, { target: { value: "calendar read event" } });
  expect(screen.getByText("Read an event")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Mail" })).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByRole("button", { name: "Calendar settings" })).toBeTruthy();
  click("All extensions");
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Search extensions" }), { key: "Escape" });
  expect(screen.getByRole("button", { name: "Install" })).toBeTruthy();
});

it("resets the page on search and keeps the filtered collection on return from details", () => {
  const snapshot = {
    ...signedInAccount.snapshot,
    entries: Array.from({ length: 14 }, (_, index) => {
      const id = "studio.notes-" + index;
      const latest = discover.latest!;
      return {
        ...discover,
        id,
        latest: { ...latest, otter: { ...latest.otter, id, name: "Notebook " + (index + 1) } },
      };
    }),
  };
  const account = { ...signedInAccount, snapshot };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Directory account={account} />
    </QueryClientProvider>,
  );
  expect(screen.getAllByRole("button", { name: "Install" })).toHaveLength(6);
  click("Next");
  expect(screen.getByText("7–12 of 14")).toBeTruthy();
  click("Notebook 9");
  click("All extensions");
  expect(screen.getByText("7–12 of 14")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "Search extensions" }), {
    target: { value: "Notebook 14" },
  });
  expect(screen.getAllByRole("button", { name: "Install" })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  click("Built in");
  expect(screen.getByText("No matching extensions")).toBeTruthy();
  click("Clear search and filters");
  expect(screen.getByText("1–6 of 14")).toBeTruthy();
});
