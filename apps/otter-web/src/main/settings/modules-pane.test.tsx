import { testPort } from "@otter/client/testing";
// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { setHost } from "@otter/client/host";
import { SettingsSearchTargetProvider } from "@otter/ui/components/settings";
import { TooltipProvider } from "@otter/ui/components/tooltip";
import { defineExtension } from "@otterware/sdk";
import { CATALOG_LIMITS, type CatalogEntry } from "@otterware/sdk/host";
import { catalogHost } from "../extensions/catalog/host";
import { moveRailModule, useRailModules } from "../modules/rail";
import { setModuleVisible } from "../modules/installed-preferences";
import { SettingsNav } from "./settings-nav";
import { ModulesPane } from "./modules-pane";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("../features", () => ({ features: {} }));
vi.mock("../os-names", () => ({ osNames: { computer: "computer" } }));
vi.mock("../error-reports", () => ({ errorReportsAvailable: false }));
vi.mock("../usage", () => ({ usageAvailable: false }));
vi.mock("../keybindings/dispatch", () => ({ useCommandHandlers: vi.fn() }));
vi.mock("../support/report-problem", () => ({ requestProblemReport: vi.fn() }));
vi.mock("@otter/extension-browser/ui/store", () => ({ openLink: vi.fn() }));
vi.mock("../extensions/builtins", () => {
  const view = () => null;
  return {
    EXTENSIONS: ["Mail", "Calendar", "Agents", "Drive", "Browser"].map((title) => {
      const id = title.toLowerCase();
      return {
        manifest: {
          id,
          name: title,
          description: "Bundled " + title,
          contributes: { modules: [{ id, title, home: "home" }], settings: [{ id, title }] },
        },
        modules: [{ id, Icon: view, Sidebar: view, Main: view, Settings: view }],
      };
    }),
  };
});

function install(i: number, settings = true, title = "Café notes " + i): CatalogEntry {
  const id = "studio.notes" + i;
  const otter = defineExtension({
    apiVersion: 1,
    id,
    name: "Team notebook " + i,
    description: "Shared lists for the team.",
    dataUse: "Stored on this device.",
    permissions: ["storage.local"],
    platforms: ["web"],
    contributes: {
      connectionProviders: [{ id: "list", title: "Work" }],
      modules: [{ id: "notes", title }],
      ...(settings ? { settings: [{ id: "lists", title: "Notebooks " + i }] } : {}),
    },
  });
  const release = { version: "1.0.0", sha256: "a".repeat(64), otter };
  return {
    id,
    source: "directory",
    activation: crypto.randomUUID(),
    latest: release,
    installed: {
      release,
      grants: otter.permissions,
      enabled: true,
      connections: [],
      previous: null,
    },
  };
}

const host = catalogHost(new QueryClient(), false);
const invoke = vi.fn(async () => {});
let account: (state: { user: null; realtime: "off"; accountDataId?: string }) => void;
function sync(entries: CatalogEntry[], owner = "copy") {
  act(() => host.sync({ owner, entries, revision: 1, developerMode: false }));
}

beforeEach(() => {
  vi.stubGlobal("desktopBridge", {
    platform: "web",
    rpc: testPort(invoke),
    on(name: string, handler: typeof account) {
      if (name === "otter:state") account = handler;
      return () => {};
    },
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const storage = new Map<string, string>();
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
});
afterEach(() => {
  cleanup();
  host.stop();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const select = vi.fn();
const handled = vi.fn();
function Settings({ target, pane = "modules" }: { target?: string; pane?: string }) {
  return (
    <TooltipProvider>
      <nav>
        <SettingsNav pane={pane} onSelect={select} onBack={vi.fn()} />
      </nav>
      <SettingsSearchTargetProvider targetId={target ?? null} onTargetHandled={handled}>
        <ModulesPane target={target} />
      </SettingsSearchTargetProvider>
    </TooltipProvider>
  );
}

const search = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });
const sidebar = () => within(screen.getByRole("navigation"));
const filter = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Search modules" });
const settingsSearch = () => sidebar().getByRole("combobox", { name: "Search settings" });
const installed = () => sidebar().getByRole("button", { name: /Installed modules/ });

const notes = "ext-studio--notes1--notes";
const notesMode = "workspace:" + notes;
const installedKey = "otter:installed-modules:copy";

it("keeps installed visibility and rail positions local to a copy through pause and expiry", () => {
  const entry = install(1);
  sync([entry]);
  const { result } = renderHook(useRailModules);
  const order = () => result.current.map(({ mode }) => mode);
  const bundled = order().slice(0, -1);
  expect(order().at(-1)).toBe(notesMode);
  act(() => moveRailModule(result.current, notesMode, bundled[0], false));
  expect(order()).toEqual([notesMode, ...bundled]);
  expect(localStorage.getItem("otter:mode-order")).toEqual(JSON.stringify(bundled));
  act(() => setModuleVisible(notes, false));
  expect(order()).toEqual(bundled);
  sync([{ ...entry, installed: { ...entry.installed!, enabled: false } }]);
  act(() => {
    account({ realtime: "off", user: null, accountDataId: "copy" });
    host.stop();
  });
  sync([entry]);
  expect(order()).toEqual(bundled);
  act(() => setModuleVisible(notes, true));
  expect(order()).toEqual([notesMode, ...bundled]);
  expect(invoke).not.toHaveBeenCalled();
  sync([entry], "copy-b");
  expect(order()).toEqual([...bundled, notesMode]);
  expect(localStorage.getItem(installedKey)).toBeNull();
});

it("forgets removed installations and erases saved choices on explicit sign-out", () => {
  sync([install(1)]);
  const { result } = renderHook(useRailModules);
  act(() => moveRailModule(result.current, notesMode, result.current[0].mode, false));
  act(() => setModuleVisible(notes, false));
  sync([]);
  expect(localStorage.getItem(installedKey)).toBeNull();
  sync([install(1)]);
  expect(result.current.at(-1)?.mode).toBe(notesMode);
  act(() => setModuleVisible(notes, false));
  expect(localStorage.getItem(installedKey)).toContain(notes);
  act(() => account({ realtime: "off", user: null }));
  expect(localStorage.getItem(installedKey)).toBeNull();
});

it("follows other windows of the same copy and keeps local choices if storage refuses a write", () => {
  sync([install(1)]);
  const { result } = renderHook(useRailModules);
  const notify = (owner: string) => {
    const key = "otter:installed-modules:" + owner;
    localStorage.setItem(key, JSON.stringify({ hidden: [notes], order: [] }));
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
  };
  notify("copy-b");
  expect(result.current).toHaveLength(6);
  act(() => setModuleVisible(notes, false));
  act(() => setModuleVisible(notes, true));
  expect(localStorage.getItem("otter:installed-modules:copy-b")).toContain(notes);
  notify("copy");
  expect(result.current).toHaveLength(5);
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new Error("Denied");
  });
  act(() => setModuleVisible(notes, true));
  expect(result.current).toHaveLength(6);
  expect(invoke).not.toHaveBeenCalled();
});

it("leaves five modules compact and manages installs with or without a dedicated page", () => {
  render(<Settings />);
  expect(screen.queryByRole("textbox", { name: "Search modules" })).toBeNull();
  expect(screen.queryByText("From installed extensions")).toBeNull();
  expect(sidebar().getByRole("button", { name: "Calendar" })).toBeTruthy();
  sync([install(1), install(2, false)]);
  expect(screen.getAllByRole("switch")).toHaveLength(7);
  expect(sidebar().queryByRole("button", { name: /Installed modules/ })).toBeNull();
  expect(sidebar().queryByRole("button", { name: "Café notes 2" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Manage Team notebook 2" }));
  expect(navigate).toHaveBeenLastCalledWith({
    to: "/settings/$pane/$item",
    params: { pane: "extensions", item: "studio.notes2" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Manage Team notebook 1" }));
  expect(navigate).toHaveBeenLastCalledWith({
    to: "/settings/$pane",
    params: { pane: "ext-studio--notes1--notes" },
  });
  search(settingsSearch(), "studio.notes2");
  fireEvent.click(screen.getByRole("option", { name: /Team notebook 2/ }));
  expect(select).toHaveBeenLastCalledWith("extensions", undefined, "studio.notes2");
});

it("disambiguates identical module names in the sidebar, switches and search results", () => {
  sync([install(2, true, "Tasks"), install(1, true, "Tasks")]);
  render(<Settings />);
  const rows = sidebar().getAllByRole("button", { name: /Tasks/ });
  expect(rows.map((row) => row.textContent)).toEqual([
    "Tasks · studio.notes1",
    "Tasks · studio.notes2",
  ]);
  fireEvent.click(rows[1]);
  expect(select).toHaveBeenLastCalledWith("ext-studio--notes2--notes");
  fireEvent.click(screen.getByRole("switch", { name: "Hide Tasks (studio.notes2)" }));
  expect(screen.getByRole("switch", { name: "Hide Tasks (studio.notes1)" })).toBeTruthy();
  search(settingsSearch(), "tasks");
  fireEvent.click(screen.getByRole("option", { name: "Tasks, Modules · studio.notes1" }));
  expect(select).toHaveBeenLastCalledWith("modules", "module-ext-studio--notes1--notes", undefined);
});

it("filters a full directory and restores and focuses a hidden result on a search jump", () => {
  const count = CATALOG_LIMITS.installations;
  sync(Array.from({ length: count }, (_, i) => install(i + 1)));
  const { rerender } = render(<Settings />);
  expect(screen.getAllByRole("switch")).toHaveLength(5 + count);
  search(filter(), "cafe studio.notes" + count);
  expect(screen.getAllByRole("switch")).toHaveLength(1);
  fireEvent.click(screen.getByRole("switch", { name: /Hide Café/ }));
  expect(screen.getByRole("switch", { name: /Show Café/ }).getAttribute("aria-checked")).toBe(
    "false",
  );
  search(filter(), "absent");
  expect(screen.getByRole("status").textContent).toBe("No matching modules");
  search(settingsSearch(), "cafe notes " + count);
  fireEvent.keyDown(settingsSearch(), { key: "Enter" });
  const target = "module-ext-studio--notes" + count + "--notes";
  expect(select).toHaveBeenLastCalledWith("modules", target, undefined);
  rerender(<Settings target={target} />);
  expect(handled).toHaveBeenCalledOnce();
  expect(filter().value).toBe("");
  expect(document.activeElement?.id).toBe(target);
  expect(screen.getAllByRole("switch")).toHaveLength(5 + count);
  rerender(<Settings />);
  expect(document.activeElement?.id).toBe(target);
});

it("keeps a deep-linked pane visible when collapsed and searches undisplayed panes by keyboard", () => {
  sync(Array.from({ length: 10 }, (_, i) => install(i)));
  render(<Settings pane="ext-studio--notes7--notes" />);
  expect(installed().getAttribute("aria-expanded")).toBe("false");
  expect(sidebar().getByRole("button", { name: "Café notes 7" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(sidebar().queryByRole("button", { name: "Café notes 9" })).toBeNull();
  fireEvent.click(installed());
  expect(installed().getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(sidebar().getByRole("button", { name: "Café notes 9" }));
  expect(select).toHaveBeenLastCalledWith("ext-studio--notes9--notes");
  fireEvent.click(installed());
  search(settingsSearch(), "notebooks 9");
  fireEvent.keyDown(settingsSearch(), { key: "Enter" });
  expect(select).toHaveBeenLastCalledWith("ext-studio--notes9--notes", undefined, undefined);
});

it("drops unavailable rows and stale keyboard selections when the account or grants change", () => {
  const revoked = install(15);
  revoked.installed!.grants = [];
  const paused = install(16);
  paused.installed!.enabled = false;
  sync([install(11), install(12), install(13), install(14), revoked, paused]);
  render(<Settings />);
  expect(screen.getAllByRole("switch")).toHaveLength(9);
  search(settingsSearch(), "notebooks");
  expect(screen.getAllByRole("option")).toHaveLength(4);
  fireEvent.keyDown(settingsSearch(), { key: "ArrowUp" });
  sync([install(22)], "copy-b");
  expect(screen.queryByText("Café notes 11")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Search modules" })).toBeNull();
  expect(screen.getByRole("option").getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(settingsSearch(), { key: "Enter" });
  expect(select).toHaveBeenLastCalledWith("ext-studio--notes22--notes", undefined, undefined);
  act(() => host.stop());
  expect(screen.getAllByRole("switch")).toHaveLength(5);
  expect(screen.queryByText("From installed extensions")).toBeNull();
});
