import type { ThemeAppearance, ThemeDefinition } from "@otter/shared/themes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  getCustomThemes,
  getThemeDefinition,
  installCustomTheme,
  invalidateCustomThemes,
  removeCustomTheme,
} from "../../theme/custom-themes";
import { parseThemeFile, THEME_FILE_VERSION } from "../../theme/theme-files";
import { themeColorToHex } from "../../theme/theme-color";
import { createVividThemeColors, getThemeModes } from "../../theme/theme-palette";
import { appearanceLockReason, saveTheme, themeMergeTarget } from "./save-theme";
import {
  changeDraftColor,
  changeDraftMode,
  colorsForSave,
  createThemeDraft,
} from "./theme-editor-draft";
import { highlightedRoles } from "./theme-editor-roles";

vi.mock("@otter/client/preferences", () => ({
  setSyncedPreference: (key: string, value: string) => window.localStorage.setItem(key, value),
}));

function palette(name: string, appearance: ThemeAppearance): ThemeDefinition {
  return parseThemeFile({
    version: THEME_FILE_VERSION,
    name,
    appearance,
    colors: {
      canvas: appearance === "light" ? "#fffaf0" : "#1d1429",
      accent: "#345fed",
      border: "#123456",
    },
  });
}

describe("theme editor drafts", () => {
  it("uses the seed's available appearance and preserves hand-tuned colors until conversion", () => {
    const source = palette("Night", "dark");
    const draft = createThemeDraft("light", null, source, "Night copy");
    expect(draft).toMatchObject({ name: "Night copy", appearance: "dark", advanced: true });
    expect(colorsForSave(draft).dark).toEqual(source.colors);
    const changed = changeDraftColor(draft, "accent", "#f47043");
    expect(changed.colors.dark.border).toBe(source.colors.border);
    expect(themeColorToHex(source.colors.accent)).toBe("#345fed");

    const guided = changeDraftMode(changed, false, null);
    expect(guided.colors.dark).toEqual(
      createVividThemeColors("dark", source.colors.canvas, changed.colors.dark.accent),
    );
    expect(guided.colors.light).toEqual(draft.colors.light);
  });

  it("keeps an untouched managed pair intact across a visit to Advanced", () => {
    const source = {
      ...palette("Day", "light"),
      managed: true,
      variants: { dark: palette("Night", "dark").colors },
    };
    const draft = createThemeDraft("dark", source);
    expect(draft.advanced).toBe(false);
    const advanced = changeDraftMode(draft, true, source);
    expect(colorsForSave(changeDraftMode(advanced, false, source))).toEqual(draft.colors);
    const edited = changeDraftColor(advanced, "canvas", "#0b1510");
    const guided = changeDraftMode(edited, false, source);
    for (const mode of ["light", "dark"] as const) {
      const { canvas, accent } = edited.colors[mode];
      expect(guided.colors[mode]).toEqual(createVividThemeColors(mode, canvas, accent));
    }
  });

  it("keeps partial input editable without regenerating the other palette", () => {
    const draft = createThemeDraft("light", null);
    const partial = changeDraftColor(draft, "accent", "#f4");
    expect(partial.colors.light).toEqual({ ...draft.colors.light, accent: "#f4" });
    const next = changeDraftColor(partial, "accent", "#f47150");
    expect(themeColorToHex(next.colors.light.accent)).toBe("#f47150");
    expect(colorsForSave(next).dark).toEqual(draft.colors.dark);
  });

  it("spotlights matching guided values and the entire selected advanced family", () => {
    const colors = { ...palette("Paper", "light").colors, canvas: "#FFAA00", border: " #ffaa00 " };
    expect(highlightedRoles("canvas", false, colors)).toContain("border");
    expect(highlightedRoles("canvas", true, colors)).toEqual(["canvas", "chrome", "toolbar"]);
    expect(highlightedRoles("accent", true, colors)).toContain("focus");
  });
});

describe("saving a theme", () => {
  const storage = new Map<string, string>();
  function persist(key: string, value: string) {
    storage.set(key, value);
  }
  const write = vi.fn(persist);
  beforeEach(() => {
    storage.clear();
    write.mockReset();
    vi.stubGlobal("window", {
      localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: write },
    });
    invalidateCustomThemes();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    invalidateCustomThemes();
  });

  it("rolls back a failed activation so the same creation can be retried", () => {
    const draft = createThemeDraft("light", null, null, "Day");
    expect(() => saveTheme(draft, null, null, () => false)).toThrow("could not be made active");
    expect(getCustomThemes()).toEqual([]);
    const onSaved = vi.fn(() => true);
    saveTheme(draft, null, null, onSaved);
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: "day", managed: true }), {
      created: true,
    });
  });

  it("copies only an imported palette until the other appearance is edited", () => {
    const source = palette("Night", "dark");
    const draft = createThemeDraft("light", null, source, "Night copy");
    saveTheme(draft, null, null, () => true);
    const [copy] = getCustomThemes();
    expect(getThemeModes(copy!)).toEqual(["dark"]);
    expect(copy!.colors).toEqual(source.colors);

    const paired = changeDraftColor(
      { ...draft, appearance: "light", name: "Pair" },
      "accent",
      "#2244aa",
    );
    saveTheme(paired, null, null, () => true);
    const pair = getCustomThemes().find((theme) => theme.label === "Pair")!;
    expect(pair.variants?.dark).toEqual(source.colors);
    expect(themeColorToHex(pair.colors.accent)).toBe("#2244aa");
  });

  it("keeps both palettes when duplicating a theme in light mode", () => {
    const source = getThemeDefinition("ocean")!;
    const draft = createThemeDraft("light", null, source, "Ocean copy");
    saveTheme(draft, null, null, () => true);
    const [copy] = getCustomThemes();
    expect(copy!.variants?.dark?.canvas).toEqual(draft.colors.dark.canvas);
  });

  it("keeps the draft when the edited theme disappears from the library", () => {
    const saved = installCustomTheme(palette("Day", "light"));
    const previous = getCustomThemes();
    const draft = changeDraftColor(createThemeDraft("light", saved), "accent", "#f47043");
    removeCustomTheme(saved.id);
    const editing = getThemeDefinition(saved.id, getCustomThemes());
    expect(editing).toBeNull();
    expect(getThemeDefinition(saved.id, previous)).toBe(saved);

    const onSaved = vi.fn(() => true);
    saveTheme(draft, editing, themeMergeTarget(draft.name, editing), onSaved);
    const [recreated] = getCustomThemes();
    expect(themeColorToHex(recreated!.colors.accent)).toBe("#f47043");
    expect(onSaved).toHaveBeenCalledWith(recreated, { created: true });
  });

  it("merges by renamed label or original id, retaining the target's metadata and original colors", () => {
    const target = installCustomTheme({
      ...palette("First name", "light"),
      label: "Sunrise",
      collection: { id: "sky", label: "Sky" },
      managed: true,
    });
    expect(themeMergeTarget(" sunrise ", null)).toBe(target);
    expect(themeMergeTarget("First Name", null)).toBe(target);
    expect(themeMergeTarget("Sunrise", target)).toBeNull();
    expect(themeMergeTarget(" ", null)).toBeNull();
    expect(appearanceLockReason("light", null, target)).toContain("already has a light");
    expect(appearanceLockReason("dark", target, null)).toContain("has no dark");
    expect(appearanceLockReason("dark", null, target)).toBeNull();

    const onSaved = vi.fn(() => true);
    saveTheme(createThemeDraft("dark", null, null, "Sunrise"), null, target, onSaved);
    const [saved] = getCustomThemes();
    expect(saved).toMatchObject(target);
    expect(getThemeModes(saved!)).toEqual(["light", "dark"]);
    expect(onSaved).toHaveBeenCalledWith(saved, { created: false, mergedAppearance: "dark" });
  });

  it("preserves the base, collection and opposite variant when editing a pair", () => {
    const pair = installCustomTheme({
      ...palette("Sky", "dark"),
      variants: { light: palette("Sun", "light").colors },
      collection: { id: "pack", label: "Pack" },
    });
    const draft = changeDraftColor(createThemeDraft("light", pair), "border", "#d0efa4");
    const onSaved = vi.fn(() => true);
    saveTheme({ ...draft, name: "Clear sky" }, pair, null, onSaved);
    const [saved] = getCustomThemes();
    expect(saved).toMatchObject({
      id: pair.id,
      label: "Clear sky",
      colors: pair.colors,
      collection: pair.collection,
    });
    expect(themeColorToHex(saved!.variants!.light!.border)).toBe("#d0efa4");
    expect(onSaved).toHaveBeenCalledWith(saved, { created: false });
  });

  it("rejects a collision without writing to either theme or requesting activation", () => {
    const day = installCustomTheme(palette("Day", "light"));
    const other = installCustomTheme(palette("Other", "light"));
    const draft = { ...createThemeDraft("light", other), name: "Day" };
    const onSaved = vi.fn(() => true);
    write.mockClear();
    expect(() => saveTheme(draft, other, day, onSaved)).toThrow("already has a light palette");
    expect(write).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(getCustomThemes()).toEqual([day, other]);
  });

  it("restores both palettes on an activation failure after retiring the edited theme", () => {
    const day = installCustomTheme({ ...palette("Day", "light"), managed: true });
    const night = installCustomTheme(palette("Night", "dark"));
    const draft = { ...createThemeDraft("dark", night), name: "Day" };
    expect(() => saveTheme(draft, night, day, () => false)).toThrow("could not be made active");
    expect(getCustomThemes()).toEqual([day, night]);
    saveTheme(draft, night, day, () => true);
    expect(getCustomThemes()).toHaveLength(1);
    expect(getCustomThemes()[0]).toMatchObject({
      id: "day",
      colors: day.colors,
      variants: { dark: night.colors },
    });
    expect(getCustomThemes()[0]).not.toHaveProperty("managed");
  });

  it("reverts a partial merge if retiring the edited theme fails", () => {
    const day = installCustomTheme(palette("Day", "light"));
    const night = installCustomTheme(palette("Night", "dark"));
    const draft = { ...createThemeDraft("dark", night), name: "Day" };
    const onSaved = vi.fn(() => true);
    write.mockImplementationOnce(persist).mockImplementationOnce(() => {
      throw new Error("storage full");
    });
    expect(() => saveTheme(draft, night, day, onSaved)).toThrow("Failed to write");
    expect(onSaved).not.toHaveBeenCalled();
    expect(getCustomThemes()).toEqual([day, night]);
    invalidateCustomThemes();
    expect(getCustomThemes()).toEqual([day, night]);
  });
});
