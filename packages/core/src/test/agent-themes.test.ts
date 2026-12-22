import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const ui = vi.hoisted(() => ({ values: {} as Record<string, string> }));

vi.mock("@otter/runtime/preferences/preferences", () => ({
  readUiPreferences: () => Effect.sync(() => ({ ...ui.values })),
  changeUiPreference: (key: string, value: string) =>
    Effect.sync(() => {
      ui.values[key] = value;
    }),
}));

const { themeTools } = await import("@otter/extension-agents/core/tools/themes");

const confirmed: string[] = [];
const ctx = {
  caller: { mode: () => "approval-required" as const, turn: () => null },
  confirm: (detail: string) =>
    Effect.sync(() => {
      confirmed.push(detail);
    }),
};

function tool(name: string) {
  const found = themeTools.find((t) => t.name === name);
  if (!found) throw new Error(`No tool ${name}`);
  return (args: Record<string, unknown> = {}) =>
    Effect.runPromise(found.run(args, ctx)) as Promise<any>;
}

const stored = () => JSON.parse(ui.values["otter:themes:v1"] ?? "[]");

beforeEach(() => {
  ui.values = { "otter:theme": "ocean", "otter:theme-source": "system" };
  confirmed.length = 0;
});

describe("theme tools", () => {
  it("keeps unfamiliar theme fields when rewriting a library with a broken entry", async () => {
    const theme = {
      id: "custom",
      label: "Custom",
      appearance: "dark",
      colors: { canvas: "#123456", future: "#456789" },
      variants: { contrast: { text: "#112233" } },
      future: { accent: true },
    };
    ui.values["otter:themes:v1"] = JSON.stringify([
      null,
      { id: "bad", colors: { canvas: 1 } },
      theme,
    ]);
    await tool("save_theme")({ name: "Dusk", from: "ocean", wear: false });
    expect(stored()).toContainEqual(theme);
    expect(stored()).toHaveLength(2);
    await tool("save_theme")({ theme: "custom", dark: { text: "#112244" } });
    expect(stored()).toContainEqual({ ...theme, colors: { ...theme.colors, text: "#112244" } });
  });
  it("lists the themes and what's worn", async () => {
    const list = await tool("list_themes")();
    expect(list.wearing).toBe("ocean");
    expect(list.themes.find((t: { id: string }) => t.id === "ocean")).toMatchObject({
      builtIn: true,
      appearances: ["light", "dark"],
    });
  });

  it("reads a built-in as painted, with only the roles the app paints", async () => {
    const ocean = await tool("get_theme")({ theme: "ocean" });
    expect(ocean.builtIn).toBe(true);
    expect(ocean.dark.canvas).toBeTruthy();
    expect(ocean.dark.border).toMatch(/^#[0-9a-f]{6}$/);
    expect(ocean.dark).not.toHaveProperty("terminalBackground");
  });

  it("changing the worn built-in makes a copy and wears it in its place", async () => {
    const saved = await tool("save_theme")({
      theme: "ocean",
      dark: { canvas: "#1A1B26", messageAction: "#f97316" },
    });
    expect(saved).toMatchObject({ id: "ocean-copy", name: "Ocean copy", wearing: "ocean-copy" });
    expect(ui.values["otter:theme"]).toBe("ocean-copy");
    const original = await tool("get_theme")({ theme: "ocean" });
    expect((await tool("get_theme")({ theme: saved.id })).light).toEqual(original.light);
    const [copy] = stored();
    const dark = copy.appearance === "dark" ? copy.colors : copy.variants.dark;
    expect(dark).toMatchObject({ canvas: "#1a1b26", messageAction: "#f97316" });
    expect(confirmed[0]).toContain("Make the theme “Ocean copy” from Ocean and wear it");
    expect(confirmed[0]).toContain("dark canvas #1a1b26");
  });

  it("changes a theme of the user's own in place, keeping what the user wears", async () => {
    await tool("save_theme")({ name: "Dusk", from: "ocean", wear: false });
    expect(ui.values["otter:theme"]).toBe("ocean");
    const updated = await tool("save_theme")({
      theme: "dusk",
      light: { text: "#111111" },
      name: "Dusk 2",
    });
    expect(updated.wearing).toBe("ocean");
    const [dusk] = stored();
    expect(dusk).toMatchObject({ id: "dusk", label: "Dusk 2" });
    const light = dusk.appearance === "light" ? dusk.colors : dusk.variants.light;
    expect(light.text).toBe("#111111");
  });

  it("uses one theme for both appearances without changing the color scheme", async () => {
    const use = themeTools.find((t) => t.name === "use_theme")!;
    expect(Object.keys(use.input.properties)).toEqual(["theme"]);
    expect(await tool("use_theme")({ theme: "grove" })).toEqual({ wearing: "grove" });
    expect(ui.values).toEqual({ "otter:theme": "grove", "otter:theme-source": "system" });
    expect(confirmed).toEqual(["Wear the theme “Grove”"]);
  });

  it("starts a new theme from the selected theme and edits the two palettes independently", async () => {
    const original = await tool("get_theme")({ theme: "ocean" });
    const saved = await tool("save_theme")({ name: "Dusk", light: { text: "#111111" } });
    expect(saved.wearing).toBe("dusk");
    await tool("save_theme")({ theme: "dusk", dark: { text: "#eeeeee" } });
    const dusk = await tool("get_theme")({ theme: "dusk" });
    expect(dusk.light).toEqual({ ...original.light, text: "#111111" });
    expect(dusk.dark).toEqual({ ...original.dark, text: "#eeeeee" });
    expect((await tool("list_themes")()).wearing).toBe("dusk");
  });

  it("can add a missing palette to the selected theme without changing the existing one", async () => {
    ui.values["otter:themes:v1"] = JSON.stringify([
      { id: "ink", label: "Ink", appearance: "light", colors: { text: "#111111" } },
    ]);
    await tool("use_theme")({ theme: "ink" });
    await tool("save_theme")({ theme: "ink", dark: { text: "#eeeeee" } });
    const ink = await tool("get_theme")({ theme: "ink" });
    expect(ink.light).toEqual({ text: "#111111" });
    expect(ink.dark).toMatchObject({ text: "#eeeeee", canvas: expect.any(String) });
    expect(ui.values["otter:theme"]).toBe("ink");
  });

  it("leaves the selected theme alone when copying a different built-in", async () => {
    const saved = await tool("save_theme")({ theme: "grove", light: { text: "#111111" } });
    expect(saved.wearing).toBe("ocean");
    expect(ui.values["otter:theme"]).toBe("ocean");
  });

  it("turns down what the app can't paint", async () => {
    await expect(tool("save_theme")({ dark: { canvas: "blue" } })).rejects.toThrow(/color like/);
    await expect(tool("save_theme")({ dark: { nope: "#000000" } })).rejects.toThrow(
      /isn't a theme role/,
    );
    await expect(tool("get_theme")({ theme: "missing" })).rejects.toThrow(/No theme/);
    await expect(tool("use_theme")({ theme: "missing" })).rejects.toThrow(/No theme/);
    expect(stored()).toEqual([]);
  });
});
