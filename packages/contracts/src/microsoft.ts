import { ACCOUNT_SERVICES, type ResourceKind } from "./connections.ts";

export type SharedMailAccess = "address" | "directory";

export function assertSharedMailGranted(
  requested: SharedMailAccess | undefined,
  scope: string | undefined,
) {
  if (!requested || !scope) return;
  const scopes = new Set(
    scope.split(" ").map((s) => s.replace("https://graph.microsoft.com/", "")),
  );
  if (!scopes.has("Mail.ReadWrite.Shared") || !scopes.has("Mail.Send.Shared"))
    throw new Error("Microsoft didn’t grant shared mail access.");
  if (requested === "directory" && !scopes.has("User.ReadBasic.All"))
    throw new Error("Microsoft didn’t grant directory access. You can still enter an address.");
}

export function outlookScopes(
  services: readonly ResourceKind[] = ACCOUNT_SERVICES,
  sharedMail?: SharedMailAccess,
): string[] {
  return [
    "openid",
    "email",
    "profile",
    // A refresh token, so the mailbox stays signed in.
    "offline_access",
    "https://graph.microsoft.com/User.Read",
    ...(services.includes("mail")
      ? [
          "https://graph.microsoft.com/Mail.ReadWrite",
          "https://graph.microsoft.com/Mail.Send",
          "https://graph.microsoft.com/MailboxSettings.ReadWrite",
          ...(sharedMail
            ? [
                "https://graph.microsoft.com/Mail.ReadWrite.Shared",
                "https://graph.microsoft.com/Mail.Send.Shared",
              ]
            : []),
          ...(sharedMail === "directory" ? ["https://graph.microsoft.com/User.ReadBasic.All"] : []),
        ]
      : []),
    ...(services.includes("calendar") ? ["https://graph.microsoft.com/Calendars.ReadWrite"] : []),
  ];
}

export const OUTLOOK_SCOPES = outlookScopes();

export const MICROSOFT_AUTHORITY = "https://login.microsoftonline.com/common/oauth2/v2.0";

export const MICROSOFT_CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
