import { expect, it } from "vite-plus/test";
import { normalizeKey, parseStroke } from "./keys";

it.each([
  ["mod+k", "mod+k"],
  [" CMD+Shift+K ", "meta+shift+k"],
  ["command+a", "meta+a"],
  ["control+option+del", "ctrl+alt+delete"],
  ["opt+space", "alt+space"],
  ["+", "+"],
  ["++", "+"],
  ["mod++", "mod++"],
  ["shift+mod++", "mod+shift++"],
  ["g i", "g i"],
])("reads %s as %s", (typed, normalized) => {
  expect(normalizeKey(typed)).toBe(normalized);
});

it.each(["", "  ", "mod", "shift+", "a+b", "+a", "mod+++", "+++", "a++"])(
  "refuses %j as a stroke",
  (typed) => {
    expect(parseStroke(typed)).toBeNull();
  },
);
