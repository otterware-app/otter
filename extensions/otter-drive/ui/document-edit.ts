import type { DrivePreview } from "../shared/api";
import { parseDelimited } from "../shared/table";

export type Edit = { text: string } | { sheets: { name: string; rows: string[][] }[] };

export function editable(preview: DrivePreview | undefined): Edit | null {
  if (!preview || "url" in preview || preview.truncated) return null;
  if (preview.kind === "workbook")
    return { sheets: preview.sheets.map((s) => ({ name: s.name, rows: s.rows })) };
  if (preview.kind === "table")
    return {
      // Every row: an edit is saved over the whole file.
      sheets: [
        {
          name: "Sheet1",
          rows: parseDelimited(preview.text, preview.delimiter ?? ",", Number.POSITIVE_INFINITY),
        },
      ],
    };
  return { text: preview.text };
}

export function columnName(i: number): string {
  let name = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

export function editCell(rows: string[][], row: number, column: number, value: string) {
  const next = rows.slice();
  while (next.length <= row) next.push([]);
  const cells = next[row]!.slice();
  while (cells.length <= column) cells.push("");
  cells[column] = value;
  next[row] = cells;
  return next;
}
