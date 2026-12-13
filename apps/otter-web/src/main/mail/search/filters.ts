import type { MailAccount } from "@otter/client/mail/types";
import { capabilitiesOf } from "@otter/client/mail/capabilities";
import { clearDates, getOperator, hasToken, setOperator } from "@otter/client/mail/gmail-query";
import { searchAccounts } from "./scope";

export function activeMailboxes(accounts: MailAccount[], scope: string[]) {
  const ids = searchAccounts(
    accounts.map(({ id }) => id),
    scope,
  );
  const selected = ids.flatMap((id) => accounts.find((a) => a.id === id) ?? []);
  const stars = !selected.length || selected.some((account) => capabilitiesOf(account).stars);
  const important = selected.some((account) => capabilitiesOf(account).categories);
  return { selected, stars, important };
}

export function searchFilters(query: string, stars: boolean, important: boolean) {
  return [
    { label: "Attachments", token: "has:attachment" },
    { label: "Unread", token: "is:unread" },
    { label: stars ? "Starred" : "Flagged", token: "is:starred" },
    { label: "Important", token: "is:important", hidden: !important },
  ].map((filter) => ({ ...filter, active: hasToken(query, filter.token) }));
}

export function queryDate(query: string, boundary: "after" | "before") {
  return (getOperator(query, boundary) ?? "").replaceAll("/", "-");
}

export function withDates(query: string, after: string, before: string) {
  let next = clearDates(query);
  if (after) next = setOperator(next, "after", after.replaceAll("-", "/"));
  if (before) next = setOperator(next, "before", before.replaceAll("-", "/"));
  return next;
}
