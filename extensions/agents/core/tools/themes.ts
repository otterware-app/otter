import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import { evaluate } from "@otter/runtime/effects";
import * as Effect from "effect/Effect";
import {
  APP_THEMES,
  OTTER_THEME,
  THEME_COLOR_ROLES,
  type ThemeAppearance,
  type ThemeDefinition,
} from "@otter/shared/themes";
import { displayedThemeColors, PAINTED_ROLES } from "@otter/shared/theme-display";
import { readUiPreferences, changeUiPreference } from "@otter/runtime/preferences/preferences";
import { optBool, optStr, str, type AgentTool, type ToolArgs } from "@otter/runtime/tool-input";

const LIBRARY = "otter:themes:v1";
const WORN = "otter:theme";
const MODES = ["light", "dark"] as const;

type Palette = Record<string, string>;
type StoredTheme = {
  id: string;
  label: string;
  appearance: ThemeAppearance;
  colors: Palette;
  variants?: Partial<Record<ThemeAppearance, Palette>>;
};

const palette = S.Record(recordKey, S.String);
const isTheme = S.is(S.Struct({ id: S.String, colors: palette }));
/** Kept whole: an edit writes the whole library back. */
const storedTheme = S.declare((value): value is StoredTheme => isTheme(value));
const readLibrary = S.decodeUnknownOption(S.fromJsonString(readableItems(storedTheme)));

function library(raw: string | undefined): StoredTheme[] {
  return Option.getOrElse(readLibrary(raw ?? "[]"), () => []);
}

function palettes(theme: StoredTheme): Partial<Record<ThemeAppearance, Palette>> {
  return { ...theme.variants, [theme.appearance]: theme.colors };
}

function builtIn(id: string): ThemeDefinition | undefined {
  return APP_THEMES.find((t) => t.id === id);
}

function paletteOf(id: string, own: StoredTheme[]): Partial<Record<ThemeAppearance, Palette>> {
  const theme = builtIn(id);
  if (theme) {
    const out: Partial<Record<ThemeAppearance, Palette>> = {};
    for (const mode of MODES) {
      const colors = displayedThemeColors(theme, mode);
      if (colors) out[mode] = { ...colors };
    }
    return out;
  }
  const custom = own.find((t) => t.id === id);
  if (!custom) throw new Error(`No theme "${id}". Use list_themes to see them.`);
  return palettes(custom);
}

const preferences = Effect.gen(function* () {
  const ui = yield* readUiPreferences();
  const own = library(ui[LIBRARY]);
  const id = ui[WORN];
  const wearing = id && (builtIn(id) || own.some((t) => t.id === id)) ? id : OTTER_THEME.id;
  return { own, wearing, colorScheme: ui["otter:theme-source"] ?? "system" };
});

function painted(palette: Palette): Palette {
  return Object.fromEntries(Object.entries(palette).filter(([role]) => role in PAINTED_ROLES));
}

function color(value: unknown, where: string): string {
  const css = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (/^#[0-9a-f]{6}$/.test(css) || /^oklch\(\s*[\d.]+\s+[\d.]+\s+[\d.]+\s*\)$/.test(css))
    return css;
  throw new Error(`${where} must be a color like "#1a1b26" or "oklch(0.6 0.1 250)".`);
}

function changes(args: ToolArgs, mode: ThemeAppearance): Palette | undefined {
  const value = args[mode];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value))
    throw new Error(`"${mode}" must be an object of role: color.`);
  const out: Palette = {};
  for (const [role, css] of Object.entries(value)) {
    if (!(THEME_COLOR_ROLES as readonly string[]).includes(role))
      throw new Error(
        `"${role}" isn't a theme role. Roles: ${Object.keys(PAINTED_ROLES).join(", ")}.`,
      );
    out[role] = color(css, `${mode}.${role}`);
  }
  return out;
}

function newId(name: string, taken: Set<string>): string {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 44) || "custom-theme";
  let id = base;
  for (let n = 2; taken.has(id) || ["system", "light", "dark"].includes(id); n++)
    id = `${base}-${n}`;
  return id;
}

function stored(
  id: string,
  label: string,
  modes: Partial<Record<ThemeAppearance, Palette>>,
  previous?: StoredTheme,
): StoredTheme {
  const [first, second] = MODES.filter((m) => modes[m]);
  if (!first) throw new Error("A theme needs a light or a dark palette.");
  return {
    ...previous,
    id,
    label,
    appearance: first,
    colors: modes[first]!,
    ...(second ? { variants: { ...previous?.variants, [second]: modes[second]! } } : {}),
  };
}

const ROLES_HELP = Object.entries(PAINTED_ROLES)
  .map(([role, what]) => `${role} (${what})`)
  .join(", ");

const paletteArg = (mode: ThemeAppearance) => ({
  type: "object",
  additionalProperties: { type: "string" },
  description: `Colors to set in the ${mode} palette, role → "#rrggbb" or "oklch(L C H)". Only these change.`,
});

export const themeTools: AgentTool[] = [
  {
    name: "list_themes",
    title: "List themes",
    description:
      "Lists the app's themes, the selected theme for both appearances, and the color scheme (system, light or dark).",
    input: { type: "object", properties: {} },
    readOnly: true,
    run: () =>
      Effect.gen(function* () {
        const { own, wearing, colorScheme } = yield* preferences;
        return {
          wearing,
          colorScheme,
          themes: [
            ...APP_THEMES.map((t) => ({
              id: t.id,
              name: t.label,
              builtIn: true,
              appearances: MODES.filter((m) => displayedThemeColors(t, m)),
            })),
            ...own.map((t) => ({
              id: t.id,
              name: t.label,
              builtIn: false,
              appearances: MODES.filter((m) => palettes(t)[m]),
            })),
          ],
        };
      }),
  },
  {
    name: "get_theme",
    title: "Get theme",
    description: `A theme's colors for each appearance it has, by role (the roles the app paints). Roles: ${ROLES_HELP}.`,
    input: {
      type: "object",
      properties: { theme: { type: "string", description: "Its id (from list_themes)." } },
      required: ["theme"],
    },
    readOnly: true,
    run: (args) =>
      Effect.gen(function* () {
        const id = yield* evaluate(() => str(args, "theme"));
        const { own } = yield* preferences;
        const modes = yield* evaluate(() => paletteOf(id, own));
        return {
          id,
          builtIn: Boolean(builtIn(id)),
          ...Object.fromEntries(MODES.filter((m) => modes[m]).map((m) => [m, painted(modes[m]!)])),
        };
      }),
  },
  {
    name: "save_theme",
    title: "Save theme",
    description:
      "Makes a theme of the user's own, or changes one, setting the colors given (every other color stays). " +
      "Editing a built-in creates a copy and selects it if the original was selected. " +
      "A new theme starts from `from` or the current theme and is selected unless `wear` is false. " +
      `Roles: ${ROLES_HELP}. Contrast matters: keep text readable on its background.`,
    input: {
      type: "object",
      properties: {
        theme: {
          type: "string",
          description: "The theme to change, by id. Leave out to make a new one.",
        },
        name: { type: "string", description: "A new theme's name, or a new name for `theme`." },
        from: { type: "string", description: "The theme a new one starts from, by id." },
        light: paletteArg("light"),
        dark: paletteArg("dark"),
        wear: { type: "boolean", description: "Wear a new theme now (default true)." },
      },
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const { own, wearing } = yield* preferences;
        const { target, name, changed, existing, source, modes } = yield* evaluate(() => {
          const target = optStr(args, "theme");
          const name = optStr(args, "name")?.slice(0, 48);
          const edits = { light: changes(args, "light"), dark: changes(args, "dark") };
          const changed = MODES.flatMap((m) =>
            Object.entries(edits[m] ?? {}).map(([role, css]) => `${m} ${role} ${css}`),
          );
          const existing = target ? own.find((t) => t.id === target) : undefined;
          const source = target ?? optStr(args, "from") ?? wearing;
          const modes = paletteOf(source, own);
          for (const mode of MODES) {
            if (!edits[mode]) continue;
            modes[mode] = {
              ...(modes[mode] ??
                paletteOf(wearing, own)[mode] ??
                displayedThemeColors(OTTER_THEME, mode)),
              ...edits[mode],
            };
          }

          return { target, name, changed, existing, source, modes };
        });
        if (existing) {
          const label = name ?? existing.label;
          yield* ctx.confirm(
            [
              `Change the theme “${existing.label}”${name ? `, renamed “${name}”` : ""}`,
              ...changed,
            ].join("\n"),
          );
          const next = yield* evaluate(() =>
            own.map((t) => (t.id === existing.id ? stored(t.id, label, modes, t) : t)),
          );
          yield* changeUiPreference(LIBRARY, JSON.stringify(next));
          ctx.changed?.({
            action: "updated",
            title: label,
            target: { kind: "theme", id: existing.id },
          });
          return {
            id: existing.id,
            name: label,
            appearances: MODES.filter((m) => modes[m]),
            wearing,
          };
        }

        const label =
          name ??
          `${(builtIn(source)?.label ?? own.find((t) => t.id === source)?.label) || "Custom"} copy`;
        const id = newId(label, new Set([...APP_THEMES.map((t) => t.id), ...own.map((t) => t.id)]));
        const wear = target
          ? target === wearing
          : ((yield* evaluate(() => optBool(args, "wear"))) ?? true);
        yield* ctx.confirm(
          [
            `Make the theme “${label}” from ${builtIn(source)?.label ?? source}` +
              (wear ? " and wear it" : ""),
            ...changed,
          ].join("\n"),
        );
        yield* changeUiPreference(LIBRARY, JSON.stringify([...own, stored(id, label, modes)]));
        ctx.changed?.({ action: "created", title: label, target: { kind: "theme", id } });
        if (wear) yield* changeUiPreference(WORN, id);
        return {
          id,
          name: label,
          appearances: MODES.filter((m) => modes[m]),
          wearing: wear ? id : wearing,
        };
      }),
  },
  {
    name: "use_theme",
    title: "Use theme",
    description:
      "Selects one theme for both light and dark appearances without changing the color scheme.",
    input: {
      type: "object",
      properties: {
        theme: { type: "string", description: "Its id (from list_themes)." },
      },
      required: ["theme"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const id = yield* evaluate(() => str(args, "theme"));
        const { own } = yield* preferences;
        const name = builtIn(id)?.label ?? own.find((t) => t.id === id)?.label;
        if (!name)
          return yield* Effect.fail(new Error(`No theme "${id}". Use list_themes to see them.`));
        yield* ctx.confirm(`Wear the theme “${name}”`);
        yield* changeUiPreference(WORN, id);
        ctx.changed?.({ action: "updated", title: name, target: { kind: "theme", id } });
        return { wearing: id };
      }),
  },
];
