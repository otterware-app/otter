import { aliasMailboxLook, aliasMailboxesOf } from "../client/alias-mailboxes.ts";
import {
  customMailboxLook,
  customMailboxMembers,
  parseCustomMailboxes,
  type CustomMailbox,
  type CustomMember,
} from "../client/custom-mailboxes.ts";
import { grantsService } from "../client/capabilities.ts";
import { useAccounts } from "../client/hooks.ts";
import type { MailAccount } from "../client/types.ts";

import {
  useMailboxArrangement,
  usePreference,
} from "@otter/otter-mail-mobile/extension-kit/settings/preferences";

export type Mailbox = { look: MailAccount; account: MailAccount; alias?: string; enabled: boolean };

/** A custom mailbox, made on the Mac or the web: several mailboxes' folders as one. */
export type CustomBox = {
  look: MailAccount;
  custom: CustomMailbox;
  members: CustomMember[];
  enabled: boolean;
};

export const isCustomBox = (entry: Mailbox | CustomBox): entry is CustomBox => "custom" in entry;

export function useMailboxes() {
  const accounts = useAccounts();
  const arrangement = useMailboxArrangement();
  const customValue = usePreference("mail:custom-mailboxes");
  const all = (accounts.data ?? []).filter((account) => grantsService(account, "mail"));
  const positions = new Map(arrangement.order.map((id, index) => [id, index]));
  const isEnabled = (id: string) => !arrangement.off.includes(id);
  const sort = (a: string, b: string) =>
    (positions.get(a) ?? Infinity) - (positions.get(b) ?? Infinity);
  const mailboxes: Mailbox[] = [...all]
    .sort((a, b) => sort(a.id, b.id))
    .flatMap((account) => [
      { account, look: account, enabled: isEnabled(account.id) },
      ...aliasMailboxesOf(account, all)
        .sort((a, b) => sort(a.id, b.id))
        .map((entry) => ({
          account,
          look: aliasMailboxLook(entry),
          alias: entry.alias.address,
          enabled: isEnabled(account.id) && isEnabled(entry.id),
        })),
    ]);
  const onAccounts = all.filter((account) => isEnabled(account.id));
  const onAliases = onAccounts.flatMap((account) =>
    aliasMailboxesOf(account, all).filter((entry) => isEnabled(entry.id)),
  );
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(customValue ?? "null");
  } catch {}
  const customs: CustomBox[] = parseCustomMailboxes(parsed).map((custom) => ({
    look: customMailboxLook(custom),
    custom,
    members: customMailboxMembers(custom, onAccounts, onAliases),
    enabled: isEnabled(custom.id),
  }));
  /**
   * The custom mailboxes turned on, among `shown` as the Mac and the web order them: one not
   * ordered yet comes first, as a new one starts at the top there.
   */
  const ordered = (shown: Mailbox[]): (Mailbox | CustomBox)[] => {
    const at = (entry: Mailbox | CustomBox) =>
      positions.get(entry.look.id) ?? (isCustomBox(entry) ? -1 : Infinity);
    const result: (Mailbox | CustomBox)[] = [...shown];
    for (const box of customs.filter((entry) => entry.enabled).sort((a, b) => at(a) - at(b))) {
      const before = result.findIndex((entry) => at(entry) > at(box));
      result.splice(before === -1 ? result.length : before, 0, box);
    }
    return result;
  };
  return { ...accounts, mailboxes, customs, ordered };
}
