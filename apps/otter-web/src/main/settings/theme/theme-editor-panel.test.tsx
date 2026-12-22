// @vitest-environment jsdom
import type { ThemeAppearance, ThemeDefinition } from "@otter/shared/themes";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getCustomThemes, installCustomTheme } from "../../theme/custom-themes";
import { invalidateCustomThemes } from "../../theme/custom-themes";
import { parseThemeFile, THEME_FILE_VERSION } from "../../theme/theme-files";
import { ThemeEditorPanel } from "./theme-editor-panel";

const preview = vi.hoisted(() => vi.fn());
vi.mock("@otter/client/preferences", () => ({
  setSyncedPreference: (key: string, value: string) => window.localStorage.setItem(key, value),
}));
vi.mock("../../theme/apply-theme", () => ({ applyThemeColorPreview: preview }));
vi.mock("./use-theme-role-usage", () => ({
  useThemeRoleUsage: (role: string | null) => (role === "accent" ? 1 : null),
}));
vi.mock("./theme-editor-frame", () => ({
  ThemeEditorFrame: ({
    title,
    subtitle,
    children,
  }: Record<"title" | "subtitle", string> & { children: React.ReactNode }) => (
    <section aria-label={title}>
      <output>{subtitle}</output>
      {children}
    </section>
  ),
}));
vi.mock("./theme-color-picker", async (original) => ({
  getThemeRoleLabel: (await original<typeof import("./theme-color-picker")>()).getThemeRoleLabel,
  ThemeColorField: ({
    label,
    role,
    selected,
    onChange,
    onSelect,
    onToggleSelected,
  }: Record<string, never> & Record<`on${string}`, (role: string, value?: string) => void>) => (
    <div role="listitem" aria-label={label} data-selected={selected}>
      <button onClick={() => onSelect(role)}>{`select ${label}`}</button>
      <button onClick={() => onToggleSelected(role)}>{`toggle ${label}`}</button>
      <button onClick={() => onChange(role, "#336699")}>{`change ${label}`}</button>
    </div>
  ),
}));

function palette(name: string, appearance: ThemeAppearance): ThemeDefinition {
  return parseThemeFile({
    version: THEME_FILE_VERSION,
    name,
    appearance,
    colors: { canvas: appearance === "light" ? "#fffaf0" : "#1d1429", accent: "#345fed" },
  });
}

beforeEach(() => {
  localStorage.clear();
  invalidateCustomThemes();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

type Props = Parameters<typeof ThemeEditorPanel>[0];
function open(props: Partial<Props> = {}) {
  const calls = {
    onOpenChange: vi.fn(),
    onSaved: vi.fn((..._args: Parameters<Props["onSaved"]>) => true),
    restoreTheme: vi.fn(),
  };
  const panel = (more: Partial<Props> = {}) => (
    <ThemeEditorPanel
      open
      editingTheme={null}
      initialAppearance="light"
      {...calls}
      {...props}
      {...more}
    />
  );
  const view = render(panel());
  return {
    ...view,
    ...calls,
    show: (more: Partial<Props>) => view.rerender(panel(more)),
    name: (value: string) =>
      fireEvent.change(view.getByPlaceholderText(/Theme name|e.g. Aurora/), { target: { value } }),
    fields: () => view.getAllByRole("listitem").map((item) => item.getAttribute("aria-label")),
  };
}

it("creates a theme from two colors, previewing until it closes", () => {
  const view = open();
  expect(view.getByLabelText("Create theme")).toBeTruthy();
  expect(view.getByRole("status").textContent).toBe("Select a color below");
  expect(view.fields()).toEqual(["Background", "Accent"]);
  const create = view.getByText("Create theme").closest("button")!;
  expect(create.disabled).toBe(true);
  view.name("Mine");
  const before = preview.mock.calls.length;
  fireEvent.click(view.getByText("change Accent"));
  expect(preview.mock.calls.length).toBeGreaterThan(before);
  fireEvent.click(create);
  expect(view.onSaved.mock.calls[0]![0].label).toBe("Mine");
  expect(view.onOpenChange).toHaveBeenCalledWith(false);
  view.show({ open: false });
  expect(view.container.childElementCount).toBe(0);
  expect(view.restoreTheme).toHaveBeenCalledOnce();
  view.show({ open: true });
  expect((view.getByPlaceholderText("e.g. Aurora") as HTMLInputElement).value).toBe("");
});

it("counts the uses of the selected color", () => {
  const view = open();
  fireEvent.click(view.getByText("select Accent"));
  expect(view.getByRole("status").textContent).toBe("Accent color · 1 use");
  fireEvent.click(view.getByText("select Background"));
  expect(view.getByRole("status").textContent).toBe("Background · 0 uses");
  fireEvent.click(view.getByText("toggle Background"));
  expect(view.getByRole("status").textContent).toBe("Select a color below");
});

it("filters the advanced colors, and forgets one the two-color editor doesn't have", () => {
  const view = open();
  const advanced = view.getByLabelText("Use advanced theme colors");
  fireEvent.click(advanced);
  const all = view.fields().length;
  const filter = view.getByLabelText("Filter colors");
  fireEvent.change(filter, { target: { value: "sidebar" } });
  expect(view.fields().length).toBeLessThan(all);
  expect(view.fields().length).toBeGreaterThan(0);
  fireEvent.change(filter, { target: { value: "zzz" } });
  expect(view.getByText("No matches.")).toBeTruthy();
  fireEvent.change(filter, { target: { value: "border" } });
  fireEvent.click(view.getAllByText(/^select .*[Bb]order/)[0]!);
  expect((filter as HTMLInputElement).value).toBe("");
  expect(view.getByRole("status").textContent).toMatch(/order · 0 uses/);
  fireEvent.click(advanced);
  expect(view.getByRole("status").textContent).toBe("Select a color below");
  expect(view.fields()).toEqual(["Background", "Accent"]);
});

it("adds the missing palette to a theme with the same name", () => {
  installCustomTheme(palette("Dawn", "light"));
  const view = open();
  view.name("dawn");
  expect(view.getByText("Add dark palette")).toBeTruthy();
  const light = view.getByText("Light");
  expect(light.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(light);
  expect(view.getByText("Add dark palette")).toBeTruthy();
  fireEvent.click(view.getByText("Add dark palette"));
  expect(view.onSaved.mock.calls[0]![1]).toEqual({ created: false, mergedAppearance: "dark" });
  expect(getCustomThemes()).toHaveLength(1);
});

it("edits a theme, or merges it into another, saying why it couldn't", () => {
  const dawn = installCustomTheme(palette("Dawn", "light"));
  installCustomTheme(palette("Dusk", "light"));
  const view = open({ editingTheme: dawn });
  expect(view.getByLabelText("Edit theme")).toBeTruthy();
  expect(view.getByText("Save changes")).toBeTruthy();
  view.name("Dusk");
  fireEvent.click(view.getByText("Merge into “Dusk”"));
  expect(view.getByText(/“Dusk” already has a light palette/)).toBeTruthy();
  view.name("Dawn 2");
  expect(view.queryByText(/already has/)).toBeNull();
  view.onSaved.mockImplementationOnce(() => {
    throw "?";
  });
  fireEvent.click(view.getByText("Save changes"));
  expect(view.getByText("Could not save the theme.")).toBeTruthy();
  expect(view.onOpenChange).not.toHaveBeenCalled();
});
