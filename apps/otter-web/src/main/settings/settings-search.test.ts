import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { availableExtensions, extensionEnabled, featureEnabled } from "../extensions/registry";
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
    {
      id: "mail",
      owner: { id: "mail", name: "Mail" },
      manifest: { title: "Mail", description: "Test module" },
    },
  ]),
  isModuleSettingsPaneOn: (pane: string) => pane === "mail",
  settingsPaneModule: (pane: string) => ({ manifest: { title: pane } }),
}));
vi.mock("../extensions/registry", () => ({
  appPlatform: () => "web",
  extensionEnabled: vi.fn(() => true),
  featureEnabled: vi.fn(() => true),
  availableExtensions: vi.fn(() => [
    {
      manifest: {
        id: "translation",
        name: "Translation",
        description: "Translate messages",
        contributes: { settings: [{ id: "mail", title: "Translation" }] },
      },
      mailFeatures: [
        {
          id: "translation",
          name: "Translation",
          description: "Translate messages",
          keywords: "foreign",
        },
        {
          id: "phonetics",
          name: "Phonetics",
          description: "Show pronunciation",
          keywords: "phonemes",
        },
      ],
    },
    {
      manifest: {
        id: "todoist",
        name: "Todoist",
        contributes: { settings: [{ id: "accounts", title: "Todoist" }] },
        description: "Tasks",
      },
    },
    {
      manifest: {
        id: "sample",
        name: "Sample",
        contributes: {
          settings: [
            { id: "accounts", title: "Sample" },
            { id: "mail", title: "Sample mail" },
            { id: "extensions", title: "Sample install" },
          ],
        },
        description: "Sample service",
      },
    },
  ]),
}));

describe("Settings search", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(extensionEnabled).mockReturnValue(true);
    vi.mocked(featureEnabled).mockReturnValue(true);
  });

  it("resolves anchors and blank queries without enumerating modules or extensions", () => {
    expect(searchableSetting("contrast")).toEqual({ id: "contrast", title: "Contrast" });
    expect(searchableSetting(moduleSearchAnchorId("mail"))).toEqual({ id: "module-mail" });
    expect(searchSettings(" \t ")).toEqual([]);
    expect(availableAppModules).not.toHaveBeenCalled();
    expect(availableExtensions).not.toHaveBeenCalled();
  });

  it("finds navigation and its optional label in Appearance even when the label is hidden", () => {
    for (const query of ["module menu", "hide rail", "show workspace name"]) {
      expect(searchSettings(query)).toContainEqual(
        expect.objectContaining({ id: "navigation-style", pane: "appearance" }),
      );
    }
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
      expect.objectContaining({
        id: "extension-sample-accounts",
        pane: "accounts",
        item: "sample",
      }),
    );
    expect(searchSettings("sample mail")).toContainEqual(
      expect.objectContaining({ id: "extension-sample-mail", pane: "mail", title: "Sample mail" }),
    );
    expect(searchSettings("sample install")).toContainEqual(
      expect.objectContaining({ pane: "extensions", item: "sample" }),
    );
    expect(searchSettings("marketplace")).toContainEqual(
      expect.objectContaining({ id: "extensions", pane: "extensions" }),
    );
    const todoist = searchSettings("todoist").map((item) => item.id);
    expect(todoist[0]).toBe("todoist");
    expect(todoist).not.toContain("extension-todoist");
  });

  it("discovers every feature in an active package, including switches that are off", () => {
    const ids = (query: string) => searchSettings(query).map((entry) => entry.id);
    expect(ids("phonemes")).toContain("phonetics");
    expect(ids("translation")).toContain("translation");
    expect(ids("translation")).not.toContain("extension-translation");
    expect(ids("translate automatically")).toContain("auto-translate");
    vi.mocked(featureEnabled).mockReturnValue(false);
    expect(ids("translate automatically")).not.toContain("auto-translate");
    expect(ids("translation")).toContain("translation");
    vi.mocked(extensionEnabled).mockReturnValue(false);
    expect(ids("phonemes")).not.toContain("phonetics");
    expect(ids("translation")).not.toContain("translation");
  });

  it("keeps the package switch discoverable without dead links to disabled contributions", () => {
    vi.mocked(extensionEnabled).mockReturnValue(false);
    const matches = searchSettings("sample service").map((item) => item.id);
    expect(matches).toEqual(["extension-sample-accounts"]);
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
