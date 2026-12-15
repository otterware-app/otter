import { parseAddressEntry, splitAddressList } from "@otter/shared/mail-address";

export {
  type ParsedAddress,
  splitAddressList,
  addressInput,
  parseAddressEntry,
  formatAddressEntry,
  normalizeAddressList,
} from "@otter/shared/mail-address";

export function senderLabel(fromName: string, fromEmail: string, accountId?: string): string {
  if (fromName && fromName !== fromEmail) return fromName;
  return accountId && fromEmail.toLowerCase() === accountId.toLowerCase() ? "Me" : fromEmail;
}

/** One sender among several, as Gmail lists them: the first name ("Rose, Julian"'s too). */
export function senderFirstName(fromName: string, fromEmail: string): string {
  if (!fromName || fromName === fromEmail) return fromEmail.split("@")[0] || fromEmail;
  const given = fromName.includes(",") ? fromName.slice(fromName.indexOf(",") + 1) : fromName;
  return given.trim().split(/\s+/)[0] || fromName;
}

export function draftRecipients(to: string) {
  const people = splitAddressList(to).map(parseAddressEntry);
  const label = people
    .map(({ name, email }) => name || email.split("@")[0])
    .filter(Boolean)
    .join(", ");
  return { first: people[0], label };
}
