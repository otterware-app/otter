import { isCoda, parseCoda, type CodaStatement } from "../../shared/import/coda";
import { decodeText, readDelimited, readWorkbook } from "../../shared/import/table";

const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_LINES = 20_000;

export type Read =
  | {
      kind: "table";
      format: "csv" | "xlsx";
      name: string;
      sheets: { name: string; rows: string[][] }[];
    }
  | { kind: "coda"; name: string; statements: CodaStatement[] };
export async function readFile(file: File): Promise<Read> {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is over 20 MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.xlsx?$/i.test(file.name)) {
    const sheets = (await readWorkbook(bytes)).filter((s) => s.rows.length);
    if (!sheets.length) throw new Error(`${file.name} has no rows.`);
    return { kind: "table", format: "xlsx", name: file.name, sheets };
  }
  const text = decodeText(bytes);
  if (isCoda(text)) return { kind: "coda", name: file.name, statements: parseCoda(text) };
  const rows = readDelimited(text);
  if (rows.length < 2) throw new Error(`${file.name} doesn't look like a statement.`);
  return { kind: "table", format: "csv", name: file.name, sheets: [{ name: file.name, rows }] };
}

const digitsOnly = (text: string | null) => (text ?? "").replace(/\W/g, "").toUpperCase();

export function statementAccount<T extends { id: string; number: string | null }>(
  accounts: T[],
  chosen: string | null,
  iban?: string | null,
) {
  if (chosen !== null) return accounts.find((a) => a.id === chosen);
  const number = digitsOnly(iban ?? null);
  const byIban = number
    ? accounts.find((account) => digitsOnly(account.number) === number)
    : undefined;
  return byIban ?? (accounts.length === 1 ? accounts[0] : undefined);
}
