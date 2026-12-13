import { describe, expect, it } from "vite-plus/test";
import { keybindingWarning, unknownVariables, type BindingRow } from "./keybinding-warnings";

const rows: BindingRow[] = [
  {
    id: "toggle",
    source: "Default",
    rule: { key: "mod+k", command: "commandPalette.toggle", when: "!dialogOpen && messageOpen" },
  },
  { id: "search", source: "Custom", rule: { key: "mod+return", command: "search.focus" } },
];

describe("keybinding warnings", () => {
  it("ignores the edited row and compares equivalent shortcuts and conditions", () => {
    expect(keybindingWarning(rows, "toggle", "Mod+K", "!dialogOpen && messageOpen")).toBeNull();
    expect(keybindingWarning(rows, "new", "Mod+K", "!dialogOpen&&messageOpen")).toContain(
      "Conflicts with",
    );
    expect(keybindingWarning(rows, "new", "Mod+K", "settingsOpen")).toBeNull();
    expect(keybindingWarning(rows, "new", "mod+enter", "settingsOpen")).toContain("Search: Focus");
    expect(keybindingWarning(rows, "new", "mod+k", undefined)).toContain("Conflicts with");
  });

  it("checks syntax before conflicts and reports each unrecognized condition once", () => {
    expect(keybindingWarning(rows, "new", "mod+", "oops")).toContain("key can't be parsed");
    expect(keybindingWarning(rows, "new", "mod+k", "!dialogOpen &&")).toContain(
      "condition can't be parsed",
    );
    expect(unknownVariables("dialogOpen || unknown || (other && unknown)")).toEqual([
      "unknown",
      "other",
    ]);
    expect(keybindingWarning(rows, "new", "mod+a", "dialogOpen && unknown")).toContain(
      "does not recognize unknown",
    );
  });
});
