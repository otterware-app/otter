import { expect, it } from "vite-plus/test";

import type { Category, EntryDetail } from "../../shared/api";
import { historyStepText } from "./entry-history.ts";

const categories = [
  { id: "food", name: "Food", parentId: null, kind: "expense" },
] as unknown as Category[];
const step = (more: object) =>
  historyStepText(
    {
      kind: "layer",
      before: {},
      undoes: null,
      ...more,
    } as unknown as EntryDetail["history"][number],
    categories,
  );

it.each([
  [{ kind: "line", before: null, after: {} }, "Added"],
  [{ kind: "line", after: null }, "Deleted"],
  [{ kind: "line", after: {} }, "Edited"],
  [{ kind: "line", after: null, undoes: "batch" }, "Deleted (undo)"],
  [{ after: {} }, "Edited"],
  [{ after: null, undoes: "batch" }, "Edited (undo)"],
  [{ after: { ruleId: null } }, "Edited"],
  [{ after: { pairedWith: "other" } }, "Paired as a transfer"],
  [{ after: { pairedWith: null } }, "Unpaired"],
  [{ after: { proofIds: ["p"], proofMark: null } }, "Proof attached"],
  [{ after: { proofIds: [] } }, "Proof detached"],
  [{ after: { proofMark: "missing" } }, "Proof marked missing"],
  [{ after: { proofMark: "not_required" } }, "Marked as needing no proof"],
  [{ after: { proofMark: null } }, "Proof mark cleared"],
  [{ after: { splits: [{}, {}], categoryId: null } }, "Split in 2"],
  [{ after: { splits: [], categoryId: "food" } }, "Category: Food"],
  [{ after: { categoryId: "gone" } }, "Category: one since removed"],
  [{ after: { categoryId: null } }, "Category cleared"],
  [{ after: { splits: [] } }, "Edited"],
  [{ after: { tabId: "t" } }, "Marked as owed"],
  [{ after: { tabId: null } }, "No longer owed"],
  [
    { after: { tags: ["a", "b"], note: "Hi", merchant: "Shop" } },
    "Merchant: Shop, note changed, tags: a, b",
  ],
  [
    { after: { tags: [], note: "", merchant: null } },
    "Merchant cleared, note cleared, tags cleared",
  ],
])("says %j as %s", (change, text) => {
  expect(step(change)).toBe(text);
});
