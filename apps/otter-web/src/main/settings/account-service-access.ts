import { grantsService } from "@otter/client/mail/capabilities";
import type { MailAccount } from "@otter/client/mail/types";
import { ACCOUNT_SERVICES, type ConnectionResource, type ResourceKind } from "@otter/contracts";
import {
  calendarPreferences,
  setCalendarPreference,
  useCalendarPreferences,
} from "../calendar/preferences";
import { setMailboxOn, useMailboxArrangement } from "../mailboxes";

export function useAccountServices(account: MailAccount): Record<ResourceKind, boolean> {
  const arrangement = useMailboxArrangement();
  const calendar = useCalendarPreferences();
  return {
    mail: grantsService(account, "mail") && !arrangement.off.includes(account.email),
    calendar: grantsService(account, "calendar") && !calendar.off.includes(account.id),
  };
}

function setCalendarOn(accountId: string, on: boolean) {
  // A sign-in may have been open while another account's preferences changed.
  const off = calendarPreferences().off.filter((id) => id !== accountId);
  setCalendarPreference("off", on ? off : [...off, accountId]);
}

export function applyChosenServices(account: MailAccount, services: ResourceKind[]) {
  setMailboxOn(account.email, services.includes("mail"));
  setCalendarOn(account.id, services.includes("calendar"));
}

export function setAccountService(account: MailAccount, kind: ResourceKind, on: boolean) {
  console.log("[Settings:setService]", { accountId: account.id, kind, on });
  if (kind === "mail") setMailboxOn(account.email, on);
  else setCalendarOn(account.id, on);
}

export async function requestAccountService(
  account: MailAccount,
  kind: ResourceKind,
  resources: readonly ConnectionResource[],
  signIn: (input: { email: string; services: ResourceKind[] }) => Promise<MailAccount | null>,
) {
  const services = ACCOUNT_SERVICES.filter(
    (service) => service === kind || resources.some((r) => r.kind === service && r.granted),
  );
  const signedIn = await signIn({ email: account.email, services });
  // Google and Microsoft can return a different account or only a subset of the requested grants.
  if (signedIn?.id === account.id && grantsService(signedIn, kind)) {
    setAccountService(account, kind, true);
  }
}
