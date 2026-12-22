// @vitest-environment jsdom
import { HotkeyManager } from "@tanstack/react-hotkeys";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { CommandHandlerKey, CommandScope } from "./commands";
import {
  activeKeybindings,
  CommandKeys,
  isCommandActive,
  useCommandHandlers,
  useCommandScope,
  type CommandHandler,
} from "./dispatch";
import { withDefaults, type Keybinding } from "./store";

const saved = vi.hoisted(() => ({ rules: [] as unknown[], listeners: new Set<() => void>() }));
vi.mock("@otter/client/bridge", () => ({ listen: () => () => {}, ipc: vi.fn() }));
vi.mock("./store", async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    saved.listeners.add(listener);
    return () => saved.listeners.delete(listener);
  };
  return {
    ...(await original<typeof import("./store")>()),
    getKeybindings: () => ({ rules: saved.rules }),
    useKeybindingsState: () => ({ rules: useSyncExternalStore(subscribe, () => saved.rules) }),
  };
});

const setRules = (custom: Keybinding[] = []) => {
  saved.rules = withDefaults(custom);
  saved.listeners.forEach((listener) => listener());
};

function Scope({ name }: { name: CommandScope }) {
  useCommandScope(name);
  return null;
}

function Handlers({ map }: { map: Partial<Record<CommandHandlerKey, CommandHandler>> }) {
  useCommandHandlers(map);
  return null;
}

function show(scopes: CommandScope[], commands: CommandHandlerKey[], page = <main />) {
  if (!saved.rules.length) setRules();
  const ran: string[] = [];
  const map = Object.fromEntries(
    commands.map((command) => [command, () => void ran.push(command)]),
  );
  const ui = (now: CommandScope[]) => (
    <>
      <CommandKeys />
      {now.map((name) => (
        <Scope key={name} name={name} />
      ))}
      <Handlers map={map} />
      {page}
    </>
  );
  const { rerender } = render(ui(scopes));
  return { ran, scopes: (now: CommandScope[]) => rerender(ui(now)) };
}

const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  !fireEvent.keyDown(target, { key, ...init });

afterEach(() => {
  cleanup();
  HotkeyManager.resetInstance();
  saved.rules = [];
});

it("runs a module's commands only while that module shows", () => {
  const { ran, scopes } = show(["mail"], ["compose.new", "message.trash", "commandPalette.toggle"]);
  press("c");
  scopes(["calendar"]);
  expect(press("c")).toBe(false);
  press("Backspace");
  press("k", { ctrlKey: true });
  expect(ran).toEqual(["compose.new", "commandPalette.toggle"]);
});

it("needs the module of a part that stayed on, as a conversation under the composer does", () => {
  const { ran, scopes } = show(["mail", "mail.message"], ["message.reply"]);
  press("r");
  scopes(["mail.message"]);
  press("r");
  expect(ran).toEqual(["message.reply"]);
});

it("leaves the main pane's keys alone while a side panel or a composer has the keyboard", () => {
  const { ran } = show(
    ["mail"],
    ["message.trash", "agent.toggle"],
    <>
      <main>list</main>
      <aside data-keyboard-pane="panel">upcoming</aside>
      <div data-composer="">toolbar</div>
    </>,
  );
  for (const pane of ["upcoming", "toolbar"]) {
    fireEvent.pointerDown(screen.getByText(pane));
    press("Backspace");
    expect(isCommandActive("message.trash")).toBe(false);
  }
  press("e", { ctrlKey: true });
  fireEvent.pointerDown(screen.getByText("list"));
  press("Backspace");
  expect(ran).toEqual(["agent.toggle", "message.trash"]);
});

it("gives the main pane the keyboard back when the panel that had it goes", () => {
  const { ran } = show(["mail"], ["message.archive"]);
  const panel = document.body.appendChild(document.createElement("div"));
  panel.dataset.keyboardPane = "panel";
  fireEvent.pointerDown(panel);
  press("e");
  panel.remove();
  press("e");
  expect(ran).toEqual(["message.archive"]);
});

it("gives Escape to the innermost part", () => {
  const { ran, scopes } = show(
    ["mail.selection", "mail.message", "mail.search", "mail"],
    ["list.clearSelection", "message.close", "search.exit"],
  );
  press("Escape");
  scopes(["mail.message", "mail.search", "mail"]);
  press("Escape");
  scopes(["mail.search", "mail"]);
  press("Escape");
  expect(ran).toEqual(["list.clearSelection", "message.close", "search.exit"]);
});

it("keeps typing in fields, and lets through only the chords a command allows", () => {
  const { ran } = show(
    ["mail", "mail.message"],
    ["message.archive", "search.focus", "list.filter", "sidebar.toggle", "message.close"],
    <input aria-label="field" />,
  );
  const field = screen.getByLabelText("field");
  field.focus();
  for (const key of ["e", "/", "Escape"]) press(key, {}, field);
  press("b", { ctrlKey: true }, field);
  expect(ran).toEqual([]);
  press("f", { ctrlKey: true, altKey: true }, field);
  expect(ran).toEqual(["list.filter"]);
});

it("waits behind a dialog or menu, but not behind a toast or a card in the page", () => {
  const { ran } = show(["calendar"], ["calendar.deleteEvent"]);
  const layer = document.body.appendChild(document.createElement("div"));
  layer.setAttribute("role", "dialog");
  press("Delete");
  expect(ran).toEqual([]);
  layer.dataset.inlineCard = "";
  press("Delete");
  layer.remove();
  expect(ran).toEqual(["calendar.deleteEvent"]);
});

it("leaves the key its usual action when a handler declines it or already handled it", () => {
  setRules();
  render(
    <>
      <CommandKeys />
      <Scope name="mail" />
      <Handlers map={{ "list.next": () => false, "message.star": () => {} }} />
    </>,
  );
  expect(press("j")).toBe(false);
  expect(press("s")).toBe(true);
});

it("runs a custom key in its command's scope, over another command's default", () => {
  setRules([
    { command: "message.archive", key: "S" },
    { command: "label.move:Travel", key: "G X" },
  ]);
  const move = vi.fn();
  const { ran } = show(["mail"], ["message.archive", "message.star"]);
  render(<Handlers map={{ "label.move": move }} />);
  for (const key of ["e", "s", "g", "x"]) press(key);
  expect(ran).toEqual(["message.archive"]);
  expect(move).toHaveBeenCalledExactlyOnceWith(expect.anything(), "Travel");
});

it("won't finish a two-key shortcut whose rule went while it was pending", () => {
  setRules([{ command: "label.move:private", key: "G X" }]);
  const move = vi.fn();
  render(
    <>
      <CommandKeys />
      <Scope name="mail" />
      <Handlers map={{ "label.move": move }} />
    </>,
  );
  press("g");
  act(() => setRules());
  press("x");
  expect(move).not.toHaveBeenCalled();
});

it("lists the shortcuts that would run now, and a shared key only for the command that wins it", () => {
  const { scopes } = show(
    ["mail.message", "mail"],
    ["list.filter", "message.find", "compose.new", "sidebar.toggle", "calendar.next"],
  );
  const listed = () => activeKeybindings().map(({ command, key }) => `${command} ${key}`);
  expect(listed().toSorted()).toEqual([
    "compose.new C",
    "list.filter Mod+Alt+F",
    "message.find Mod+F",
    "sidebar.toggle Mod+B",
  ]);
  scopes(["calendar"]);
  expect(listed()).toEqual(["sidebar.toggle Mod+B", "calendar.next ArrowRight"]);
});

it("keeps a part's keys over its module's when the module comes back under it", () => {
  const { ran, scopes } = show(["mail", "mail.message"], ["list.filter", "message.find"]);
  press("f", { ctrlKey: true });
  scopes(["mail.message"]);
  scopes(["mail", "mail.message"]);
  press("f", { ctrlKey: true });
  expect(ran).toEqual(["message.find", "message.find"]);
});
