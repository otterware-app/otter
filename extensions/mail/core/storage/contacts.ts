import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { getDb } from "./database.ts";

const readSenders = S.decodeUnknownEffect(
  S.Array(
    S.Struct({ email: S.String, name: S.NullOr(S.String), freq: S.Number, lastDate: S.Number }),
  ),
);
const readRecipients = S.decodeUnknownEffect(
  S.Array(S.Struct({ toField: S.String, cc: S.NullOr(S.String), date: S.Number })),
);
const readAddresses = S.decodeUnknownEffect(
  S.Array(S.Struct({ fromEmail: S.String, toField: S.String, cc: S.NullOr(S.String) })),
);

/** `<a@x.example><b@y.example>`: `instr` with the brackets matches whole addresses only. */
export const addressSet = (addresses: string[]): string =>
  addresses.map((address) => `<${address.toLowerCase()}>`).join("");

export function recipientsOf(to: string, cc: string | undefined): string {
  return addressSet(addressList(cc ? `${to},${cc}` : to));
}

function parseAddressEntry(entry: string): { name: string; email: string } {
  const trimmed = entry.trim();
  const match = trimmed.match(/^(.*?)\s*<([^>]+)>$/);
  if (match) {
    return { name: match[1].trim().replace(/^"|"$/g, ""), email: match[2].trim() };
  }
  return { name: "", email: trimmed };
}

function splitAddressEntries(list: string): { name: string; email: string }[] {
  const out: { name: string; email: string }[] = [];
  let current = "";
  let inQuotes = false;
  for (const ch of list) {
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === "," && !inQuotes) {
      if (current.trim()) out.push(parseAddressEntry(current));
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) out.push(parseAddressEntry(current));
  return out.filter((e) => e.email.includes("@"));
}

/** The addresses in a To or Cc line, lower-cased, in order. */
export function addressList(list: string): string[] {
  return splitAddressEntries(list).map((entry) => entry.email.toLowerCase());
}

export const suggestContacts = Effect.fnUntraced(function* (
  queryText: string,
  limit: number,
  excludeAccounts: readonly string[] = [],
) {
  const sql = yield* getDb;
  const q = queryText.trim().toLowerCase();
  if (!q) return [];

  const excluded = JSON.stringify(excludeAccounts);
  const like = `%${q.replace(/([\\%_])/g, "\\$1")}%`;

  type Entry = { name: string; email: string; freq: number; lastDate: number };
  const byEmail = new Map<string, Entry>();
  const bump = (name: string, email: string, freq: number, date: number) => {
    const key = email.toLowerCase();
    if (!key.includes("@")) return;
    const existing = byEmail.get(key);
    if (!existing) {
      byEmail.set(key, { name, email, freq, lastDate: date });
      return;
    }
    existing.freq += freq;
    if (date > existing.lastDate) existing.lastDate = date;
    if (!existing.name && name) existing.name = name;
  };

  const fromRows = yield* readSenders(
    yield* sql`
      SELECT fromEmail AS email, MAX(fromName) AS name, COUNT(*) AS freq, MAX(date) AS lastDate
        FROM messages
       WHERE (fromEmail LIKE ${like} ESCAPE '\\' OR fromName LIKE ${like} ESCAPE '\\')
         AND accountId NOT IN (SELECT value FROM json_each(${excluded}))
       GROUP BY lower(fromEmail)
    `,
  );
  for (const r of fromRows) bump(r.name ?? "", r.email, r.freq, r.lastDate);

  const recipientRows = yield* readRecipients(
    yield* sql`
      SELECT toField, cc, date FROM messages
       WHERE (toField LIKE ${like} ESCAPE '\\' OR cc LIKE ${like} ESCAPE '\\')
         AND accountId NOT IN (SELECT value FROM json_each(${excluded}))
       ORDER BY date DESC LIMIT 400
    `,
  );
  for (const r of recipientRows) {
    const list = r.cc ? `${r.toField},${r.cc}` : r.toField;
    for (const entry of splitAddressEntries(list)) {
      if (entry.email.toLowerCase().includes(q) || entry.name.toLowerCase().includes(q)) {
        bump(entry.name, entry.email, 1, r.date);
      }
    }
  }

  return [...byEmail.values()]
    .sort((a, b) => b.freq - a.freq || b.lastDate - a.lastDate)
    .slice(0, limit)
    .map((e) => ({ name: e.name === e.email ? "" : e.name, email: e.email }));
});

export type AddressCounts = Map<string, number>;

export const getAddressEvidence = Effect.fnUntraced(function* (accountId: string, limit = 2000) {
  const sql = yield* getDb;

  const recent = Effect.fnUntraced(function* (labelId: string) {
    return yield* readAddresses(
      yield* sql`
        SELECT m.fromEmail, m.toField, m.cc FROM messages m
          JOIN message_labels l
            ON l.accountId = m.accountId AND l.messageId = m.id AND l.labelId = ${labelId}
         WHERE m.accountId = ${accountId}
         ORDER BY m.date DESC LIMIT ${limit}
      `,
    );
  });
  const count = (counts: AddressCounts, email: string) => {
    const key = email.trim().toLowerCase();
    if (key.includes("@")) counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  const sentFrom: AddressCounts = new Map();
  for (const row of yield* recent("SENT")) count(sentFrom, row.fromEmail);
  const receivedAt: AddressCounts = new Map();
  for (const row of yield* recent("INBOX")) {
    const list = row.cc ? `${row.toField},${row.cc}` : row.toField;
    for (const entry of splitAddressEntries(list)) count(receivedAt, entry.email);
  }
  return { sentFrom, receivedAt };
});
