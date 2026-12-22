import * as Effect from "effect/Effect";
const DELIMITERS = [",", ";", "\t", "|"];

/** Bytes of a text statement as text: UTF-8 (BOM stripped), or Windows-1252 when it isn't valid UTF-8. UTF-16 with a BOM too. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function parse(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && !cell.trim()) {
      quoted = true;
      cell = "";
    } else if (c === delimiter) {
      row.push(cell.trim());
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else cell += c;
  }
  endRow();
  return rows;
}

/**
 * The delimiter that cuts the most rows into the same number of cells: a decimal comma or a
 * preamble line cuts a few rows in two, the real one cuts every line of the table alike.
 */
function sniffDelimiter(text: string): string {
  const head = text.slice(0, 16_384);
  const scores = DELIMITERS.map((delimiter) => {
    const widths = new Map<number, number>();
    for (const row of parse(head, delimiter)) {
      widths.set(row.length, (widths.get(row.length) ?? 0) + 1);
    }
    return Math.max(0, ...[...widths].map(([width, rows]) => (width - 1) * rows));
  });
  return DELIMITERS[scores.indexOf(Math.max(...scores))]!;
}

/** A delimited file's rows. Sniffs the delimiter among , ; tab | from the first lines; RFC 4180 quotes ("" escapes, newlines in quotes); CRLF or LF; skips blank lines; cells trimmed. */
export function readDelimited(text: string): string[][] {
  return parse(text, sniffDelimiter(text));
}

function plainNumber(value: number): string {
  const text = String(value);
  if (!text.includes("e")) return text;
  return Math.abs(value) < 1 ? value.toFixed(20).replace(/\.?0+$/, "") : BigInt(value).toString();
}

function cellText(value: unknown): string {
  // The workbook's days come as UTC midnights, whatever zone this device is in.
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number") return plainNumber(value);
  return String(value ?? "").trim();
}

/** A workbook's sheets as rows of text, first sheet first. Dates become YYYY-MM-DD, numbers plain decimals with "." (never scientific notation or locale formatting). */
export function readWorkbook(bytes: Uint8Array): Promise<{ name: string; rows: string[][] }[]> {
  return Effect.runPromise(
    Effect.tryPromise({ try: () => import("@e965/xlsx"), catch: (error) => error }).pipe(
      Effect.flatMap((XLSX) =>
        Effect.try({
          try: () => {
            const book = XLSX.read(bytes, { type: "array", cellDates: true });
            return book.SheetNames.map((name) => ({
              name,
              rows: XLSX.utils
                .sheet_to_json<unknown[]>(book.Sheets[name]!, {
                  header: 1,
                  defval: "",
                  blankrows: false,
                  raw: true,
                })
                .map((row) => row.map(cellText)),
            }));
          },
          catch: (error) => error,
        }),
      ),
    ),
  );
}
