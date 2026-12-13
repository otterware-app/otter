import { describe, expect, it } from "vite-plus/test";
import { columnName, editCell, editable } from "./document-edit";

describe("Drive document editing", () => {
  it("keeps all rows when editing beyond the preview limit", () => {
    const text = Array.from({ length: 1_010 }, (_, i) => `row-${i}\t${i}`).join("\n");
    const edit = editable({ kind: "table", text, delimiter: "\t", truncated: false });
    expect(edit && "sheets" in edit && edit.sheets[0]?.rows.at(-1)).toEqual(["row-1009", "1009"]);
  });

  it("never edits a partial preview or a content URL", () => {
    expect(editable({ kind: "text", text: "partial", truncated: true })).toBeNull();
    expect(editable({ kind: "workbook", sheets: [], truncated: true })).toBeNull();
    expect(editable({ kind: "frame", url: "https://example.org" })).toBeNull();
  });

  it("extends a short row without changing the saved version", () => {
    const rows = [["A", "B"], ["old"]];
    const edited = editCell(rows, 1, 2, "new");
    expect(edited[0]).toBe(rows[0]);
    expect(edited[1]).toEqual(["old", "", "new"]);
    expect(rows[1]).toEqual(["old"]);
  });

  it("names columns consistently across letter boundaries", () => {
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
  });
});
