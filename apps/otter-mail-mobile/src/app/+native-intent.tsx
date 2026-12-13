import { closeModals } from "../frame/navigation.ts";
import { composeHref } from "@otter/extension-mail/mobile/mailto";

/**
 * A mailto: link from another app opens a new message, from the first mailbox. A link to a
 * message (`/open`) opens in front of Search, Compose and Settings.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  if (/^mailto:/i.test(path)) return composeHref(path);
  if (!initial && /^[\w.+-]+:\/\/open\b/i.test(path)) closeModals();
  return path;
}
