import { expect, it } from "vite-plus/test";
import type { Keybinding } from "../keybindings/store";
import { keybindingWarning } from "./keybinding-warnings";

const rules: Keybinding[] = [
  { command: "commandPalette.toggle", key: "Mod+K" },
  { command: "message.archive", key: "E" },
  { command: "go.inbox", key: "G I" },
];

it("warns about a key another command has where both can run", () => {
  expect(keybindingWarning(rules, { command: "message.star", key: "E" })).toBe(
    "Also the shortcut for Archive (Mail).",
  );
  expect(keybindingWarning(rules, { command: "calendar.next", key: "Mod+K" })).toContain(
    "Command palette (Everywhere)",
  );
  expect(keybindingWarning(rules, { command: "message.star", key: "G" })).toContain("Go to Inbox");
});

it("lets separate places share a key, and a command keep its own", () => {
  expect(keybindingWarning(rules, { command: "calendar.next", key: "E" })).toBeNull();
  expect(keybindingWarning(rules, { command: "message.archive", key: "E" })).toBeNull();
});
