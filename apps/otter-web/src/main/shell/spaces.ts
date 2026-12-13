import {
  isSpaceId,
  type BROWSER_SPACE,
  type CALENDAR_SPACE,
  type CHATS_SPACE,
} from "@otter/client/places";
import { moduleOfSpace } from "../extensions/workspaces";
import type { AliasMailboxEntry } from "@otter/extension-mail/client/alias-mailboxes";
import type { CustomMailbox, CustomMember } from "@otter/extension-mail/client/custom-mailboxes";
import type { MailAccount } from "@otter/extension-mail/client/types";
import type { MailboxTab } from "../mailboxes";

export const NEW_CHAT = "new";

export type ShellSpace =
  | { kind: "chats"; id: typeof CHATS_SPACE }
  | { kind: "calendar"; id: typeof CALENDAR_SPACE }
  | { kind: "browser"; id: typeof BROWSER_SPACE };

export type Space =
  | { kind: "mailbox"; id: string; account: MailAccount }
  | { kind: "alias"; id: string; account: MailAccount; alias: AliasMailboxEntry }
  | { kind: "custom"; id: string; custom: CustomMailbox; members: CustomMember[] }
  | ShellSpace
  | { kind: "workspace"; id: string; workspace: string };

export function spaceOf(
  id: string,
  {
    accounts,
    tabs = [],
    aliases = [],
  }: { accounts: MailAccount[]; tabs?: MailboxTab[]; aliases?: AliasMailboxEntry[] },
): Space | null {
  if (isSpaceId(id)) {
    const module = moduleOfSpace(id);
    if (module?.workspace) return { kind: "workspace", id, workspace: module.id };
    if (module?.shell?.space) return module.shell.space;
  }
  const tab = tabs.find((t) => t.id === id);
  if (tab?.custom) return { kind: "custom", id, custom: tab.custom, members: tab.members };
  const account = accounts.find((a) => a.id === id);
  if (account) return { kind: "mailbox", id, account };
  const alias = aliases.find((a) => a.id === id);
  return alias ? { kind: "alias", id, account: alias.parent, alias } : null;
}

export function firstLabelOf(spaceId: string): string {
  const module = isSpaceId(spaceId) ? moduleOfSpace(spaceId) : undefined;
  return module?.manifest.home ?? "INBOX";
}

/** A module's place in the rail; these strings are also the rail's saved order. */
export type AppMode = "mail" | "calendar" | "browser" | "agent" | `workspace:${string}`;

export function modeOf(spaceId: string | null): AppMode {
  const module = spaceId && isSpaceId(spaceId) ? moduleOfSpace(spaceId) : undefined;
  return module?.mode ?? "mail";
}

export const spansMailboxes = (space: Space | null) =>
  space != null && space.kind !== "mailbox" && space.kind !== "alias";
