import { afterEach, expect, it } from "vite-plus/test";
import { entryFilter, NO_FILTERS } from "../../shared/filters";
import { filtersFor, resetFilters, setFilters } from "../place";
import { afterCategorizing, selectedIds } from "./selection";

afterEach(resetFilters);
const filter = entryFilter(null, NO_FILTERS);
const selection = { filter, ids: new Set(["shown", "absent"]) };
const rows = [{ id: "shown" }, { id: "unselected" }];

it("never includes hidden or filtered-out entries in a bulk change", () => {
  expect([...selectedIds(selection, filter, rows)]).toEqual(["shown"]);
  const other = entryFilter(null, { ...NO_FILTERS, q: "later" });
  expect([...selectedIds(selection, other, rows)]).toEqual([]);
});

it("a late save only clears the submitted selection", () => {
  const next = { filter, ids: new Set(["other"]) };
  expect(afterCategorizing(selection, selection)).toBeNull();
  expect(afterCategorizing(next, selection)).toBe(next);
});

it("keeps search text and category IDs in the workspace that selected them", () => {
  setFilters("first", { q: "coffee", category: "food" });
  expect(filtersFor("first")).toMatchObject({ q: "coffee", category: "food" });
  expect(filtersFor("second")).toEqual(NO_FILTERS);
  setFilters("second", { q: "lunch" });
  expect(filtersFor("second").category).toBeNull();
  resetFilters();
  expect(filtersFor("second")).toEqual(NO_FILTERS);
});
