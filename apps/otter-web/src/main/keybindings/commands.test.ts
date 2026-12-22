import { findAppHotkeyConflicts, type Hotkey } from "@tanstack/react-hotkeys";
import { expect, it } from "vite-plus/test";
import { COMMAND_IDS, COMMAND_SCOPES, COMMANDS, rowsOf, sectionsOf } from "./commands";
import { parseKeys } from "./keys";

const defaults = COMMAND_IDS.flatMap((id) => COMMANDS[id].keys.map((key) => ({ id, key })));

it("declares shortcuts that parse", () => {
  expect(defaults.filter(({ key }) => !parseKeys(key))).toEqual([]);
});

it("gives no key to two commands that can run in the same place", () => {
  const hotkeys = Object.fromEntries(
    defaults.map(({ id, key }) => [
      `${id} ${key}`,
      {
        hotkey: (key.includes(" ") ? key.split(" ") : key) as Hotkey,
        scope: COMMANDS[id].scope,
      },
    ]),
  );
  expect(findAppHotkeyConflicts(hotkeys)).toEqual([]);
});

it("lists every command once, in the section of the place it works in", () => {
  const sections = sectionsOf(COMMAND_IDS);
  const listed = sections.flatMap(({ groups }) => groups.flatMap(({ commands }) => commands));
  expect(listed.toSorted()).toEqual(COMMAND_IDS.toSorted());
  for (const { title, groups } of sections)
    for (const { commands } of groups)
      for (const id of commands)
        expect(COMMAND_SCOPES[COMMANDS[id as keyof typeof COMMANDS].scope].place, id).toBe(title);
});

it("lists a label's shortcut with Move, and a numbered set as one row", () => {
  const [mail] = sectionsOf([
    "message.move",
    "label.move:Travel",
    "mailbox.jump.1",
    "mailbox.jump.2",
  ]);
  expect(mail.groups.map(({ title, commands }) => [title, rowsOf(commands).length])).toEqual([
    ["Navigate", 1],
    ["Act on conversations", 2],
  ]);
});
