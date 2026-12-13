import { gmailWebLink } from "@otter/extension-mail/client/web-links";
import * as Linking from "expo-linking";

function mailScheme() {
  return Linking.resolveScheme({ isSilent: true }).endsWith(".dev")
    ? "dev.otterware.mail.dev"
    : "dev.otterware.mail";
}

/** A Gmail link opens its conversation in Otter Mail when it's installed. False: it isn't. */
export async function openInMail(href: string): Promise<boolean> {
  const link = gmailWebLink(href);
  if (!link) return false;
  const account = link.email ? `&account=${encodeURIComponent(link.email)}` : "";
  return Linking.openURL(`${mailScheme()}://open?message=${link.id}${account}`).then(
    () => true,
    () => false,
  );
}
