import { broadcast } from "../events.ts";
import { logger } from "../logger.ts";
import { platform } from "../platform.ts";
import { isSignedIn } from "./sign-in-state.ts";
import { readProfile as microsoftProfile } from "./microsoft-profile.ts";
import { captureMailbox, editAccount, listAccounts } from "./account-store.ts";
import { accountEdited } from "./linked-accounts.ts";
import type { MailAccount } from "@otter/contracts/mail-model";

const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";
const FETCH_TIMEOUT_MS = 10_000;

async function googleProfile(
  account: MailAccount,
  assertActive: () => void,
): Promise<{ name?: string; picture?: string }> {
  const token = await platform().google.getAccessToken(account.id);
  assertActive();
  const response = await fetch(USERINFO_URL, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) return {};
  return (await response.json()) as { name?: string; picture?: string };
}

async function refreshProfile(account: MailAccount, assertActive: () => void): Promise<boolean> {
  const { name, picture } =
    account.provider === "outlook"
      ? await microsoftProfile(account.id, assertActive)
      : await googleProfile(account, assertActive);
  assertActive();
  const newName = name && name !== account.name ? name : undefined;
  const newPicture = picture && picture !== account.picture ? picture : undefined;
  if (!newName && !newPicture) return false;
  let updated = account;
  const edited: ("name" | "picture")[] = [];
  const changed = await editAccount(
    account.id,
    (current) => {
      updated = { ...current };
      if (newName && current.name === account.name) {
        updated.name = newName;
        edited.push("name");
      }
      if (newPicture && current.picture === account.picture) {
        updated.picture = newPicture;
        edited.push("picture");
      }
      return updated;
    },
    assertActive,
  );
  if (!changed) return false;
  assertActive();
  await accountEdited(updated, edited);
  return true;
}

export async function refreshProfiles(
  check?: () => void,
  capture: (id: string) => ReturnType<typeof captureMailbox> | undefined = captureMailbox,
): Promise<void> {
  check?.();
  const owner = captureMailbox();
  const accounts = await listAccounts();
  if (!owner.current()) return;
  const targets = accounts.map((account) => ({ account, mailbox: capture(account.id) }));
  let changed = false;
  for (const { account, mailbox } of targets) {
    if (!mailbox?.current() || account.provider === "imap" || !isSignedIn(account)) continue;
    try {
      changed = (await refreshProfile(account, mailbox.assertActive)) || changed;
    } catch (err) {
      if (mailbox.current())
        logger.info("google-profile", `Couldn't read ${account.email}'s profile: ${String(err)}`);
    }
  }
  if (changed && owner.current()) broadcast("gmail:accounts-changed");
}
