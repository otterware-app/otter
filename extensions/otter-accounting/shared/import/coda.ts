import type { ImportLine } from "@otter/contracts/accounting";

import { minorDigits } from "../money.ts";
import { parseAmount, parseDate } from "./mapping.ts";

export type CodaStatement = {
  iban: string | null;
  currency: string | null;
  holder: string | null;
  openingMinor: number | null;
  closingMinor: number | null;
  lines: ImportLine[];
};

type Movement = {
  sequence: string;
  detail: string;
  bankReference: string;
  amountMinor: number;
  bookedOn: string;
  valueOn: string | null;
  code: string;
  structured: boolean;
  communication: string;
  customerReference: string;
  bic: string;
  account: string;
  name: string;
  information: string;
};

type OpenStatement = Omit<CodaStatement, "lines"> & { digits: number; movements: Movement[] };
type CodaRecord = { text: string; index: number };

const WIDTH = 128;

/** Positions as the standard counts them: from 1, both ends included. */
const at = (record: string, from: number, to: number) => record.slice(from - 1, to);

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

const malformed = (line: number, why: string) =>
  new Error(`Line ${line + 1} of this CODA file ${why}.`);

const date = (ddmmyy: string) =>
  parseDate(`${ddmmyy.slice(0, 2)}/${ddmmyy.slice(2, 4)}/${ddmmyy.slice(4)}`, "dmy");

/** A sign (0: credit, 1: debit) and the fifteen figures after it, the last three decimals. */
function amount(record: string, sign: number, digits: number): number | null {
  const figures = at(record, sign + 1, sign + 15);
  if (!/^[01]$/.test(record[sign - 1]!) || !/^\d{15}$/.test(figures)) return null;
  const minor = parseAmount(`${figures.slice(0, 12)}.${figures.slice(12)}`, ".", digits);
  return minor && record[sign - 1] === "1" ? -minor : minor;
}

function belgianIban(number: string): string | null {
  if (!/^\d{12}$/.test(number)) return null;
  const rest = [...`${number}111400`].reduce((sum, digit) => (sum * 10 + Number(digit)) % 97, 0);
  return `BE${String(98 - rest).padStart(2, "0")}${number}`;
}

/** Record 1's account: where the number and the currency sit depends on its structure code. */
function account(record: string): Pick<CodaStatement, "iban" | "currency"> {
  const structure = record[1];
  const currency = structure === "0" ? at(record, 19, 21) : at(record, 40, 42);
  const iban =
    structure === "0"
      ? belgianIban(at(record, 6, 17))
      : structure === "2"
        ? at(record, 6, 36).trim()
        : structure === "3"
          ? at(record, 6, 39).trim()
          : null;
  return { iban: iban || null, currency: /^[A-Z]{3}$/.test(currency) ? currency : null };
}

function line(movement: Movement): ImportLine {
  const type = movement.structured ? movement.communication.slice(0, 3) : "";
  const body = flat(movement.communication.slice(3));
  const structured =
    type === "101" && /^\d{12}/.test(body)
      ? `+++${body.slice(0, 3)}/${body.slice(3, 7)}/${body.slice(7, 12)}+++`
      : body;
  const free = movement.structured ? "" : flat(movement.communication);
  const reference = ["100", "101", "102"].includes(type)
    ? structured
    : movement.customerReference === "NOTPROVIDED"
      ? ""
      : movement.customerReference;
  const information = flat(movement.information);
  const raw = Object.entries({
    "Bank reference": movement.bankReference,
    "Transaction code": movement.code,
    Communication: flat(movement.communication),
    "Customer reference": movement.customerReference,
    "Counterparty BIC": movement.bic,
    Information: information.slice(0, 2000),
  }).filter(([, value]) => value);
  return {
    bookedOn: movement.bookedOn,
    valueOn: movement.valueOn,
    amountMinor: movement.amountMinor,
    description: (free || movement.name || (type && structured) || information).slice(0, 1000),
    counterparty: movement.name || null,
    counterpartyAccount: movement.account || null,
    reference: reference || null,
    externalId: /[^0 ]/.test(movement.bankReference)
      ? movement.bankReference + (movement.detail === "0000" ? "" : `/${movement.detail}`)
      : null,
    raw: Object.fromEntries(raw),
  };
}

function lines(movements: Movement[]): ImportLine[] {
  const bySequence = new Map<string, Movement[]>();
  for (const movement of movements) {
    bySequence.set(movement.sequence, [...(bySequence.get(movement.sequence) ?? []), movement]);
  }
  return [...bySequence.values()].flatMap((group) => {
    const whole = group[0]!;
    // A movement's details follow it under its sequence number; a type 7 detail has details
    // of its own, of type 9.
    const details = group.filter((movement, index) => {
      const next = group[index + 1];
      const detailed =
        movement.detail === "0000" || (movement.code[0] === "7" && next?.code[0] === "9");
      return !next || !detailed;
    });
    const sum = details.reduce((total, movement) => total + movement.amountMinor, 0);
    // Details that don't add up to their movement only describe it: the movement is the line.
    return (whole.detail === "0000" && sum !== whole.amountMinor ? [whole] : details).map(line);
  });
}

export function isCoda(text: string): boolean {
  const first = text.trimStart().split(/\r?\n/, 1)[0]!;
  return first.length === WIDTH && /^0{5}\d{6}/.test(first) && first[WIDTH - 1] === "2";
}

const newStatement = (): OpenStatement => ({
  iban: null,
  currency: null,
  holder: null,
  openingMinor: null,
  closingMinor: null,
  digits: 2,
  movements: [],
});

function money({ text, index }: CodaRecord, sign: number, digits: number): number {
  const minor = amount(text, sign, digits);
  if (minor === null) throw malformed(index, "has an amount that isn't a number");
  return minor;
}

function openingBalance(statement: OpenStatement, record: CodaRecord) {
  Object.assign(statement, account(record.text));
  statement.digits = statement.currency ? minorDigits(statement.currency) : 2;
  statement.openingMinor = money(record, 43, statement.digits);
  statement.holder = at(record.text, 65, 90).trim() || null;
}

function startedMovement(record: CodaRecord, digits: number): Movement {
  const { text, index } = record;
  const valueOn = date(at(text, 48, 53));
  const bookedOn = date(at(text, 116, 121)) ?? valueOn;
  if (!bookedOn) throw malformed(index, "has a movement without a date");
  return {
    sequence: at(text, 3, 6),
    detail: at(text, 7, 10),
    bankReference: at(text, 11, 31).trim(),
    amountMinor: money(record, 32, digits),
    bookedOn,
    valueOn,
    code: at(text, 54, 61),
    structured: text[61] === "1",
    communication: at(text, 63, 115),
    customerReference: "",
    bic: "",
    account: "",
    name: "",
    information: "",
  };
}

const MOVEMENT_CONTINUATIONS: Record<string, (movement: Movement, text: string) => void> = {
  "22": (movement, text) => {
    movement.communication += at(text, 11, 63);
    movement.customerReference = at(text, 64, 98).trim();
    movement.bic = at(text, 99, 109).trim();
  },
  "23": (movement, text) => {
    movement.account = at(text, 11, 44).trim().split(/\s+/)[0]!.slice(0, 64);
    movement.name = at(text, 48, 82).trim();
    movement.communication += at(text, 83, 125);
  },
  "31": (movement, text) => {
    const structured = text[39] === "1";
    const namesCounterparty = structured && at(text, 41, 43) === "001";
    if (namesCounterparty) movement.name ||= at(text, 44, 113).trim();
    movement.information += at(text, structured ? 44 : 41, 113);
  },
  "32": (movement, text) => {
    movement.information += at(text, 11, 115);
  },
  "33": (movement, text) => {
    movement.information += at(text, 11, 100);
  },
};

function continueMovement(statement: OpenStatement, kind: string, { text, index }: CodaRecord) {
  const movement = statement.movements.at(-1);
  if (!movement) throw malformed(index, "continues a movement that isn't there");
  const continuation = MOVEMENT_CONTINUATIONS[kind];
  if (!continuation) throw malformed(index, "isn't a record CODA has");
  continuation(movement, text);
}

function readRecord(statement: OpenStatement, kind: string, record: CodaRecord) {
  if (/^(22|23|3\d)$/.test(kind)) return continueMovement(statement, kind, record);
  const freeMessage = "4";
  switch (kind) {
    case "1":
      return openingBalance(statement, record);
    case "21":
      statement.movements.push(startedMovement(record, statement.digits));
      return;
    case freeMessage:
      return;
    case "8":
      statement.closingMinor = money(record, 42, statement.digits);
      return;
    default:
      throw malformed(record.index, "isn't a record CODA has");
  }
}

function closed({ digits: _digits, movements, ...statement }: OpenStatement): CodaStatement {
  return { ...statement, lines: lines(movements) };
}

const recordKind = (text: string) => (/[23]/.test(text[0]!) ? text.slice(0, 2) : text[0]!);

/** Every statement in the file (a file may hold several, each from a 0 record to a 9). Throws an Error with a plain sentence when the file is malformed. */
export function parseCoda(text: string): CodaStatement[] {
  const statements: CodaStatement[] = [];
  let open: OpenStatement | null = null;
  for (const [index, written] of text.split(/\r?\n/).entries()) {
    if (!written.trim()) continue;
    if (written.length > WIDTH) throw malformed(index, "is longer than a record's 128 characters");
    const record = { text: written.padEnd(WIDTH), index };
    const kind = recordKind(record.text);
    if (kind === "0") {
      if (open) throw malformed(index, "starts a statement before the last one ended");
      open = newStatement();
      continue;
    }
    if (!open) throw malformed(index, "comes before its statement's header");
    if (kind === "9") {
      statements.push(closed(open));
      open = null;
    } else readRecord(open, kind, record);
  }
  if (open) throw new Error("This CODA file ends before its statement does.");
  if (!statements.length) throw new Error("This file holds no CODA statement.");
  return statements;
}
