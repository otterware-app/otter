// @vitest-environment jsdom
import { SettingsSearchTargetProvider } from "@otter/ui/components/settings";
import { TooltipProvider } from "@otter/ui/components/tooltip";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { withDefaults, type Keybinding } from "../keybindings/store";
import { KeybindingsPane } from "./keybindings-pane";

const saved = vi.hoisted(() => ({ rules: [] as unknown[] }));
vi.mock("@otter/client/bridge", () => ({ listen: () => () => {}, ipc: vi.fn() }));
vi.mock("../os-names", () => ({ osNames: { computer: "computer" } }));
vi.mock("../keybindings/store", async (original) => ({
  ...(await original<typeof import("../keybindings/store")>()),
  useKeybindingsState: () => ({ rules: saved.rules, owner: null }),
}));

function show(custom: Keybinding[] = []) {
  saved.rules = withDefaults(custom);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const ui = (target?: string) => (
    <TooltipProvider>
      <SettingsSearchTargetProvider targetId={target ?? null} onTargetHandled={() => {}}>
        <KeybindingsPane target={target} />
      </SettingsSearchTargetProvider>
    </TooltipProvider>
  );
  const { rerender } = render(ui());
  return { find: (target: string) => rerender(ui(target)) };
}
const pick = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const sections = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("narrows to one module, then to what matches in it", () => {
  show();
  expect(sections()).toEqual(["Everywhere", "Mail", "Calendar", "Drive", "Agents", "Settings"]);
  pick("Calendar");
  expect(sections()).toEqual(["Calendar"]);
  fireEvent.change(screen.getByLabelText("Search keybindings"), { target: { value: "archive" } });
  expect(screen.getByText("No keybindings match your search.")).toBeTruthy();
  pick("Mail");
  expect(screen.getByText("Archive")).toBeTruthy();
});

it("offers Custom once a shortcut was changed, opening the numbered set it's in", () => {
  show();
  expect(screen.queryByRole("button", { name: "Custom" })).toBeNull();
  cleanup();
  show([{ command: "mailbox.jump.3", key: "Mod+J" }]);
  pick("Custom");
  expect(sections()).toEqual(["Mail"]);
  expect(screen.getByText("Open mailbox 3")).toBeTruthy();
  expect(screen.queryByText("Open mailbox 4")).toBeNull();
});

it("drops the filter for a shortcut a settings search opened", () => {
  const { find } = show();
  pick("Calendar");
  find("keybinding-message.archive");
  expect(document.activeElement?.id).toBe("keybinding-message.archive");
});
