import type { MailAccount, MessageSummary } from "@otter/contracts/mail-model";

export type ParsedAddress = { name: string; email: string };

// A quoted display name may contain a comma or an escaped quote. Folded headers become one line.
function tokenize(value: string, allowSemicolons: boolean) {
  const entries: string[] = [];
  let quoted = false;
  let escaped = false;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quoted && ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') quoted = !quoted;
    if (!quoted && (ch === "," || (allowSemicolons && ch === ";"))) {
      entries.push(value.slice(start, i));
      start = i + 1;
    }
  }
  return { entries, remaining: value.slice(start) };
}

function clean(entries: string[]) {
  return entries.map((entry) => entry.replace(/[\r\n]+/g, " ").trim()).filter(Boolean);
}

export function splitAddressList(value: string): string[] {
  const { entries, remaining } = tokenize(value, false);
  return clean([...entries, remaining]);
}

export function addressInput(value: string) {
  const { entries, remaining } = tokenize(value, true);
  return { entries: clean(entries), token: remaining.trimStart() };
}

export function parseAddressEntry(entry: string): ParsedAddress {
  const trimmed = entry.trim();
  const match = trimmed.match(/^(.*?)\s*<([^>]+)>$/);
  if (match) {
    return {
      name: match[1]
        .trim()
        .replace(/^"|"$/g, "")
        .replace(/\\(["\\])/g, "$1"),
      email: match[2].trim(),
    };
  }
  return { name: "", email: trimmed };
}

export function formatAddressEntry(name: string, email: string): string {
  if (!name || name === email) return email;
  if (/[",<>;\\]/.test(name)) return `"${name.replace(/(["\\])/g, "\\$1")}" <${email}>`;
  return `${name} <${email}>`;
}

export function normalizeAddressList(value: string): string {
  return splitAddressList(value).join(", ");
}

export function addressesOf(account: MailAccount): string[] {
  return [account.email, ...(account.sendAs ?? [])];
}

export function ownAddress(account: MailAccount, address: string | undefined): string | undefined {
  const wanted = address?.trim().toLowerCase();
  return wanted ? addressesOf(account).find((a) => a.toLowerCase() === wanted) : undefined;
}

/**
 * The address a reply goes out from: in an alias mailbox (`alias`, its address), that one.
 * Elsewhere as Apple Mail picks it: the mailbox's own message keeps the address it was sent
 * from; otherwise whichever of its addresses the mail was sent to (To, then Cc); else its own.
 */
export function replyAddress(
  account: MailAccount,
  message: { fromEmail: string; to: string; cc?: string },
  alias?: string,
): string {
  const recipients = [...splitAddressList(message.to), ...splitAddressList(message.cc ?? "")];
  return (
    ownAddress(account, alias) ??
    ownAddress(account, message.fromEmail) ??
    recipients.map((entry) => ownAddress(account, parseAddressEntry(entry).email)).find(Boolean) ??
    account.email
  );
}

export function computeReplyAll(
  last: MessageSummary & { cc?: string; replyTo?: string },
  ownAddresses: string[],
): { to: string; cc: string | undefined } {
  const own = ownAddresses.map((a) => a.toLowerCase());
  const fromSelf = own.includes(last.fromEmail.toLowerCase());
  const seen = new Set<string>(own);
  const to: string[] = [];
  const cc: string[] = [];
  if (!fromSelf) {
    for (const entry of splitAddressList(replyTarget(last))) {
      const email = parseAddressEntry(entry).email.toLowerCase();
      if (!email || seen.has(email)) continue;
      seen.add(email);
      to.push(entry);
    }
    seen.add(last.fromEmail.toLowerCase());
  }
  for (const entry of splitAddressList(last.to)) {
    const email = parseAddressEntry(entry).email.toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    (fromSelf ? to : cc).push(entry);
  }
  for (const entry of splitAddressList(last.cc ?? "")) {
    const email = parseAddressEntry(entry).email.toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    cc.push(entry);
  }
  if (to.length === 0) to.push(senderAddress(last));
  return { to: to.join(", "), cc: cc.length > 0 ? cc.join(", ") : undefined };
}

function senderAddress(m: MessageSummary): string {
  return formatAddressEntry(m.fromName, m.fromEmail);
}

/** Where a reply goes: Reply-To when the sender set one, else From. */
function replyTarget(m: MessageSummary & { replyTo?: string }): string {
  return m.replyTo || senderAddress(m);
}

export function computeReply(
  last: MessageSummary & { replyTo?: string },
  ownAddresses: string[],
): { to: string; cc: string | undefined } {
  const fromSelf = ownAddresses.some((a) => a.toLowerCase() === last.fromEmail.toLowerCase());
  // Replying to your own message targets its recipients instead of yourself.
  return { to: fromSelf ? last.to : replyTarget(last), cc: undefined };
}

export function prefixSubject(prefix: "Re" | "Fwd", subject: string): string {
  const already = prefix === "Re" ? /^re:/i : /^(fwd?|fw):/i;
  return already.test(subject.trim()) ? subject : `${prefix}: ${subject}`;
}
