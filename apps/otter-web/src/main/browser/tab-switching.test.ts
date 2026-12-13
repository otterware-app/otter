import { describe, expect, it } from "vite-plus/test";
import type { BrowserTab } from "@otter/browser/ui/store";
import { HOME, remainingChoices, stepTabs, stripIds } from "./tab-switching";

const page = (id: string, chatId?: string): BrowserTab => ({
  id,
  chatId,
  url: "",
  title: "",
  loading: false,
  favicon: null,
});

describe("browser tab switching", () => {
  it("only offers this chat's pages after the user's, with the home tab in full view", () => {
    const tabs = [page("a"), page("b", "one"), page("c", "two"), page("d")];
    expect(stripIds(tabs, undefined)).toEqual(["a", "d"]);
    expect(stripIds(tabs, "two", true)).toEqual(["a", "d", "c", HOME]);
  });

  it("cycles in recent order through restored and new tabs in either direction", () => {
    const open = ["a", "b", "c", HOME];
    const recent = [HOME, "gone", "c", "a"];
    const first = stepTabs(null, recent, open, false);
    expect(first).toEqual({ order: [HOME, "c", "a", "b"], selectedId: "c" });
    expect(stepTabs(first, recent, open, false)?.selectedId).toBe("a");
    expect(stepTabs(first, recent, open, true)?.selectedId).toBe(HOME);
    const back = stepTabs(null, recent, open, true);
    expect(back?.selectedId).toBe("b");
    expect(stepTabs(back, recent, open, false)?.selectedId).toBe(HOME);
  });

  it("keeps the selected page when an earlier tile closes mid-switch", () => {
    const choice = { order: ["a", "b", "c", HOME], selectedId: "c" };
    const open = ["a", "c", HOME, "new"];
    expect(remainingChoices(choice, open)).toEqual({ order: ["a", "c", HOME], selectedId: "c" });
    expect(stepTabs(choice, [], open, false)?.selectedId).toBe(HOME);
    expect(stepTabs(choice, [], open, true)?.selectedId).toBe("a");
    expect(choice.order).toEqual(["a", "b", "c", HOME]);
  });

  it("cancels a stale target, including the home tab on exiting full view", () => {
    expect(remainingChoices({ order: ["a", "b", HOME], selectedId: HOME }, ["a", "b"])).toBeNull();
    expect(remainingChoices({ order: ["a", "b", "c"], selectedId: "c" }, ["a", "b"])).toBeNull();
    expect(remainingChoices({ order: ["a", "b"], selectedId: "a" }, ["a"])).toBeNull();
    expect(stepTabs(null, [], ["only"], false)).toBeNull();
  });
});
