import type { BrowserWindow, Input, WebContents } from "electron";

import { host } from "./host.ts";

const pressesOnlyTheModifier = (input: Input) => {
  if (input.type !== "keyDown" || input.alt) return false;
  return host().modifierKey === "metaKey"
    ? input.meta && !input.control
    : input.control && !input.meta;
};

const isPanelShortcut = (input: Input, key: string) =>
  pressesOnlyTheModifier(input) && (input.shift ? key === "b" || key === "f" : key === "e");

const isFindShortcut = (input: Input, key: string) =>
  pressesOnlyTheModifier(input) && !input.shift && key === "f";

const isTabSwitch = (input: Input) =>
  input.type === "keyDown" && input.key === "Tab" && input.control && !input.meta && !input.alt;

const releasesControl = (input: Input) => input.type === "keyUp" && input.key === "Control";

export function forwardPageKeys(win: BrowserWindow, page: WebContents): void {
  let switchingTabs = false;
  const send = (channel: string, ...payload: object[]) => {
    if (!win.isDestroyed()) win.webContents.send(channel, ...payload);
  };
  page.on("before-input-event", (event, input) => {
    const key = input.key.toLowerCase();
    if (isPanelShortcut(input, key)) {
      event.preventDefault();
      send("keybindings:keydown", { key, [host().modifierKey]: true, shiftKey: input.shift });
    } else if (isFindShortcut(input, key)) {
      event.preventDefault();
      send("browser:find", { webContentsId: page.id });
    } else if (releasesControl(input) || (switchingTabs && !input.control)) {
      switchingTabs = false;
      send("browser:switchTabsDone");
    } else if (isTabSwitch(input)) {
      event.preventDefault();
      switchingTabs = true;
      send("browser:switchTabs", { back: input.shift });
    }
  });
}
