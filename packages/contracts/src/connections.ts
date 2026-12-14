import type { SharedMailAccess } from "./microsoft.ts";
import type { MailAccount } from "./mail-model.ts";

export type ResourceKind = "mail" | "calendar";

/** What a Google or Microsoft account can be used for, each asked for at sign-in. */
export const ACCOUNT_SERVICES: readonly ResourceKind[] = ["mail", "calendar"];

/**
 * What a Google or Microsoft token's `scope` grants (consent lets people untick some), or
 * undefined when the provider didn't say. Graph's scopes may come back without their resource.
 */
export function grantedServices(scope: string | undefined): ResourceKind[] | undefined {
  if (!scope) return undefined;
  const scopes = new Set(
    scope.split(" ").map((s) => s.replace("https://graph.microsoft.com/", "")),
  );
  const granted: Record<ResourceKind, string[]> = {
    mail: ["https://mail.google.com/", "Mail.ReadWrite"],
    calendar: [
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
      "https://www.googleapis.com/auth/calendar.freebusy",
      // Sign-ins from before Otter asked for exactly the three above.
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/calendar.events.owned",
      "https://www.googleapis.com/auth/calendar",
      "Calendars.ReadWrite",
    ],
  };
  return ACCOUNT_SERVICES.filter((s) => granted[s].some((name) => scopes.has(name)));
}

/** Reads a list of services (a query parameter, a stored field); none valid: undefined, every one. */
export function parseServices(value: unknown): ResourceKind[] | undefined {
  const list = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : [];
  const services = ACCOUNT_SERVICES.filter((s) => list.includes(s));
  return services.length > 0 ? services : undefined;
}

/** Installed accounts with no recorded scopes have every service their provider offers. */
export function grantsService(
  account: Pick<MailAccount, "provider" | "services">,
  service: ResourceKind,
): boolean {
  if (account.provider === "imap" && service === "calendar") return false;
  return account.services?.includes(service) ?? true;
}

export type AccessNeed = {
  operation: "listCalendars" | "saveSignature";
  consequence: string;
  allow: string;
};

export type ConnectionResource<Kind extends string = ResourceKind> = {
  kind: Kind;
  granted: boolean;
  enabled: boolean;
  needs: AccessNeed[];
};

export type ConnectionSource = "account" | "extension" | "agent" | "catalog";

export type ConnectionSummary<Kind extends string = string> = {
  id: string;
  provider: string;
  title: string;
  label: string;
  signedIn: boolean;
  source: ConnectionSource;
  resources: ConnectionResource<Kind>[];
};

export type AccountConnection = ConnectionSummary<ResourceKind> & { source: "account" };
export function isAccountConnection(row: ConnectionSummary): row is AccountConnection {
  return row.source === "account";
}

export type ConnectionProviderInfo = {
  id: string;
  title: string;
  source: ConnectionSource;
  resources: string[];
  actions: ("connect" | "reauthorize" | "disconnect")[];
};

export type ConnectionRef = {
  provider: string;
  id: string;
  /** Local account copy, or null in a standalone profile. Never forwarded to providers. */
  owner: string | null;
};

export type ConnectionOptions = {
  sharedMail?: SharedMailAccess;
  email?: string;
  services?: ResourceKind[];
};

export interface ConnectionOperations {
  accounts(): MailAccount[];
  providers(): ConnectionProviderInfo[];
  cancelSignIn(params: { owner: string | null }): void;
  list(params?: { owner: string | null }): ConnectionSummary[];
  check(params: ConnectionRef): ConnectionSummary | null;
  connect(params: Omit<ConnectionRef, "id"> & ConnectionOptions): ConnectionSummary | null;
  reauthorize(
    params: ConnectionRef & Pick<ConnectionOptions, "services" | "sharedMail">,
  ): ConnectionSummary | null;
  disconnect(params: ConnectionRef): void;
}
