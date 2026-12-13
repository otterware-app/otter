import { useConnectionProviders } from "@otter/client/connections";
import type { MailAccount } from "@otter/contracts/mail-model";
import {
  ACCOUNT_SERVICES,
  grantsService,
  type ConnectionResource,
  type ConnectionSummary,
  type ResourceKind,
} from "@otter/contracts";
import {
  calendarPreferences,
  setCalendarPreference,
  useCalendarPreferences,
} from "@otter/extension-calendar/ui/preferences";
import { setMailboxOn, useMailboxArrangement } from "../mailboxes";

export function useOfferedServices() {
  const providers = useConnectionProviders().data ?? [];
  return ACCOUNT_SERVICES.filter((kind) =>
    providers.some(
      (provider) => provider.source === "account" && provider.resources.includes(kind),
    ),
  );
}

export function useAccountServices(account: MailAccount): Record<ResourceKind, boolean> {
  const offered = useOfferedServices();
  const arrangement = useMailboxArrangement();
  const calendar = useCalendarPreferences();
  return {
    mail:
      offered.includes("mail") &&
      grantsService(account, "mail") &&
      !arrangement.off.includes(account.email),
    calendar:
      offered.includes("calendar") &&
      grantsService(account, "calendar") &&
      !calendar.off.includes(account.id),
  };
}

function setCalendarOn(accountId: string, on: boolean) {
  // A sign-in may have been open while another account's preferences changed.
  const off = calendarPreferences().off.filter((id) => id !== accountId);
  setCalendarPreference("off", on ? off : [...off, accountId]);
}

export function applyChosenServices(
  account: Pick<MailAccount, "id" | "email">,
  services: ResourceKind[],
  offered: readonly ResourceKind[] = ACCOUNT_SERVICES,
) {
  if (offered.includes("mail")) setMailboxOn(account.email, services.includes("mail"));
  if (offered.includes("calendar")) setCalendarOn(account.id, services.includes("calendar"));
}

export function setAccountService(account: MailAccount, kind: ResourceKind, on: boolean) {
  if (kind === "mail") setMailboxOn(account.email, on);
  else setCalendarOn(account.id, on);
}

export async function requestAccountService(
  account: MailAccount,
  kind: ResourceKind,
  resources: readonly ConnectionResource[],
  signIn: (input: {
    account: MailAccount;
    services: ResourceKind[];
  }) => Promise<Pick<ConnectionSummary, "id" | "resources"> | null>,
) {
  const services = ACCOUNT_SERVICES.filter(
    (service) => service === kind || resources.some((r) => r.kind === service && r.granted),
  );
  const signedIn = await signIn({ account, services });
  // Google and Microsoft can return a different account or only a subset of the requested grants.
  if (
    signedIn?.id === account.id &&
    signedIn.resources.some((resource) => resource.kind === kind && resource.granted)
  ) {
    setAccountService(account, kind, true);
  }
}
