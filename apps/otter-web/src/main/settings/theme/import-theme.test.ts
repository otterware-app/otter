import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  getCustomThemes,
  installCustomTheme,
  invalidateCustomThemes,
} from "../../theme/custom-themes";
import { getThemeModes } from "../../theme/theme-palette";
import {
  MAX_THEME_FILE_BYTES,
  describeOversizedThemeFile,
  installAndActivateTheme,
  installThemeBatch,
  parseThemeJson,
  readThemeBatch,
  resolveThemeConflicts,
} from "./import-theme";

vi.mock("@otter/client/preferences", () => ({
  setSyncedPreference: (key: string, value: string) => window.localStorage.setItem(key, value),
}));

function file(name: string, data: unknown) {
  const json = JSON.stringify(data);
  return { name, size: json.length, text: async () => json };
}

const day = { version: 1, name: "Bay", appearance: "light", colors: { canvas: "#eef8ff" } };

describe("theme imports", () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => data.set(key, value),
      },
    });
    invalidateCustomThemes();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    invalidateCustomThemes();
  });

  it("checks sizes before reading, keeps valid files and pairs VS Code variants before installation", async () => {
    const text = vi.fn(async () => "never read");
    const result = await readThemeBatch([
      { name: "large.json", size: MAX_THEME_FILE_BYTES + 1, text },
      file("day.json", day),
      file("bad.json", null),
      file("lagoon-light.json", {
        name: "Lagoon Light",
        type: "light",
        colors: { "editor.background": "#fff" },
      }),
      file("lagoon-dark.json", {
        name: "Lagoon Dark",
        type: "dark",
        colors: { "editor.background": "#123" },
      }),
    ]);
    expect(describeOversizedThemeFile(MAX_THEME_FILE_BYTES)).toBeNull();
    expect(describeOversizedThemeFile(MAX_THEME_FILE_BYTES + 1)).toContain("was not read");
    expect(text).not.toHaveBeenCalled();
    expect(result.failures).toEqual([
      "large.json: too large",
      expect.stringContaining("bad.json:"),
    ]);
    expect(result.themes.map((theme) => theme.label)).toEqual(["Bay", "Lagoon"]);
    expect(getThemeModes(result.themes[1]!)).toEqual(["light", "dark"]);
    expect(getCustomThemes()).toEqual([]);
  });

  it("leaves conflicts untouched until update is chosen, retaining the installed collection", () => {
    const collection = { id: "blue", label: "Blue" };
    const installed = installCustomTheme(parseThemeJson(JSON.stringify({ ...day, collection })));
    const replacement = parseThemeJson(JSON.stringify({ ...day, colors: { canvas: "#ccddee" } }));
    const extra = parseThemeJson(JSON.stringify({ ...day, name: "Dusk" }));
    const result = installThemeBatch([replacement, extra]);
    expect(result.failures).toEqual([]);
    expect(result.conflicts).toEqual([replacement]);
    expect(result.installed).toEqual([extra]);
    expect(getCustomThemes()).toEqual([installed, extra]);

    const updated = resolveThemeConflicts(result.conflicts, "update", null);
    expect(updated.failures).toEqual([]);
    expect(updated.resolved).toEqual([{ ...replacement, collection }]);
    invalidateCustomThemes();
    expect(getCustomThemes()).toEqual([...updated.resolved, extra]);
  });

  it("names a copy after its file, then finds a free numbered suffix without replacing a theme", () => {
    const theme = installCustomTheme(
      parseThemeJson(
        JSON.stringify({
          ...day,
          managed: true,
          variants: { dark: { canvas: "#123" } },
        }),
      ),
    );
    for (const id of ["bay-coast", "bay-1", "bay-2"]) {
      const result = resolveThemeConflicts([theme], "copy", "bay-coast.json");
      expect(result.failures).toEqual([]);
      expect(result.resolved).toMatchObject([{ id, managed: true, variants: theme.variants }]);
    }
    expect(getCustomThemes().map((entry) => entry.label)).toEqual([
      "Bay",
      "Bay Coast",
      "Bay (1)",
      "Bay (2)",
    ]);
  });

  it("permits retry after activation fails without affecting the rest of the library", () => {
    const original = installCustomTheme(parseThemeJson(JSON.stringify(day)));
    const other = parseThemeJson(JSON.stringify({ ...day, name: "Dusk" }));
    expect(() => installAndActivateTheme(other, () => false)).toThrow("could not be selected");
    invalidateCustomThemes();
    expect(getCustomThemes()).toEqual([original]);
    installAndActivateTheme(other, () => true);
    expect(getCustomThemes()).toEqual([original, other]);
  });
});
