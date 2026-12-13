import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { availableExtensions } from "../extensions/registry";
import { availableAppModules } from "../modules/registry";
import {
  moduleSearchAnchorId,
  searchableSetting,
  type SettingsSearchItem,
  type SettingsSearchItemId,
} from "./settings-catalog";
import { searchSettings } from "./settings-search";

vi.mock("../features", () => ({ features: { launchAtLogin: false, dockBadge: true } }));
vi.mock("../os-names", () => ({ osNames: { computer: "computer" } }));
vi.mock("../usage", () => ({ usageAvailable: false }));
vi.mock("../error-reports", () => ({ errorReportsAvailable: true }));
vi.mock("@otter/client/flags", () => ({ isLabVisible: () => false }));
vi.mock("../modules/registry", () => ({
  availableAppModules: vi.fn(() => [
    { id: "mail", manifest: { title: "Mail", description: "Test module" } },
  ]),
  isModuleSettingsPaneOn: (pane: string) => pane === "mail",
  settingsPaneModule: (pane: string) => ({ manifest: { title: pane } }),
}));
vi.mock("../extensions/registry", () => ({
  appPlatform: () => "web",
  availableExtensions: vi.fn(() => [
    { manifest: { id: "todoist", name: "Todoist", category: "connection", description: "Tasks" } },
    {
      manifest: {
        id: "sample",
        name: "Sample",
        category: "connection",
        description: "Sample service",
      },
    },
  ]),
}));

describe("Settings search", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves anchors and blank queries without enumerating modules or extensions", () => {
    expect(searchableSetting("contrast")).toEqual({ id: "contrast", title: "Contrast" });
    expect(searchableSetting(moduleSearchAnchorId("mail"))).toEqual({ id: "module-mail" });
    expect(searchSettings(" \t ")).toEqual([]);
    expect(availableAppModules).not.toHaveBeenCalled();
    expect(availableExtensions).not.toHaveBeenCalled();
  });

  it("keeps unavailable features and disabled panes out of the results", () => {
    const matches = (id: SettingsSearchItemId) =>
      searchSettings(searchableSetting(id).title).some((item) => item.id === id);
    expect(matches("launch-at-login")).toBe(false);
    expect(matches("dock-badge")).toBe(true);
    expect(matches("usage-analytics")).toBe(false);
    expect(matches("error-reports")).toBe(true);
    expect(searchSettings("notifications").map((item) => item.id)).toContain("notifications");
    expect(searchSettings("notifications").map((item) => item.id)).not.toContain(
      "calendar-reminders",
    );
  });

  it("includes dynamic module and connection targets without duplicating catalog entries", () => {
    expect(searchSettings("test module")).toContainEqual(
      expect.objectContaining({ id: "module-mail", pane: "modules" }),
    );
    expect(searchSettings("sample service")).toContainEqual(
      expect.objectContaining({ id: "extension-sample", pane: "accounts", item: "sample" }),
    );
    const todoist = searchSettings("todoist").map((item) => item.id);
    expect(todoist[0]).toBe("todoist");
    expect(todoist).not.toContain("extension-todoist");
  });

  it("normalizes accents, preserves ties, and places keybindings after primary results", () => {
    const items: SettingsSearchItem[] = [
      { id: "shortcut", pane: "keybindings", title: "Cafe", secondary: true },
      { id: "first", pane: "general", title: "Café menu" },
      { id: "second", pane: "general", title: "Café layout" },
      { id: "exact", pane: "general", title: "Café" },
      { id: "hidden", pane: "general", title: "Cafe", available: false },
    ];
    expect(searchSettings("  CAFE ", items).map((item) => item.id)).toEqual([
      "exact",
      "first",
      "second",
      "shortcut",
    ]);
  });
});
