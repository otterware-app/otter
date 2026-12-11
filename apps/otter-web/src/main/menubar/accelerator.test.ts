import { describe, expect, it } from "vite-plus/test";

import { isMacPlatform } from "../keybindings/keys";
import { fromAccelerator, toAccelerator } from "./accelerator";

describe("toAccelerator", () => {
  it("writes Electron's names, modifiers first", () => {
    expect(toAccelerator("meta+alt+c")).toBe("Alt+Command+C");
    expect(toAccelerator("ctrl+shift+arrowup")).toBe("Control+Shift+Up");
    expect(toAccelerator("meta+space")).toBe("Command+Space");
    expect(toAccelerator("alt+f5")).toBe("Alt+F5");
    expect(toAccelerator("meta+[")).toBe("Command+[");
    expect(toAccelerator("meta++")).toBe("Command+Plus");
    expect(toAccelerator("mod+k")).toBe(isMacPlatform ? "Command+K" : "Control+K");
  });

  it("refuses what would catch typing", () => {
    expect(toAccelerator("c")).toBeNull();
    expect(toAccelerator("shift+c")).toBeNull();
    expect(toAccelerator("g i")).toBeNull();
    expect(toAccelerator("")).toBeNull();
  });
});

describe("fromAccelerator", () => {
  it("reads it back", () => {
    expect(fromAccelerator("Alt+Command+C")).toBe("alt+meta+c");
    expect(fromAccelerator("Control+Shift+Up")).toBe("ctrl+shift+arrowup");
    expect(fromAccelerator("CommandOrControl+Plus")).toBe("mod++");
    expect(fromAccelerator("Command+Space")).toBe("meta+space");
    expect(fromAccelerator("Hyper+C")).toBeNull();
  });

  it("round-trips", () => {
    for (const stroke of ["meta+alt+c", "ctrl+shift+arrowdown", "alt+meta+enter"]) {
      const accelerator = toAccelerator(stroke)!;
      expect(toAccelerator(fromAccelerator(accelerator)!)).toBe(accelerator);
    }
  });
});
