import { getAccountColor } from "@otter/client/account-style";
import { senderLabel } from "@otter/extension-mail/client/address";
import type { MailAccount, MessageSummary } from "@otter/extension-mail/client/types";
import type { PaletteItem, PaletteGroup } from "./groups";

const MAX_MAIL_RESULTS = 12;

function formatResultDate(timestamp: number): string {
  const date = new Date(timestamp);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function Dot({ color }: { color: string }) {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>
      <span className="size-2 rounded-full" style={{ backgroundColor: color }} />
    </span>
  );
}

export function mailResults(
  messages: MessageSummary[],
  accounts: MailAccount[],
  onOpenMessage: (message: MessageSummary) => void,
): PaletteGroup[] {
  const owners = new Map(accounts.map((account) => [account.id, account]));
  const items: PaletteItem[] = [];
  for (const message of messages) {
    const account = message.accountId && owners.get(message.accountId);
    if (!account) continue;
    items.push({
      id: `message:${JSON.stringify([account.id, message.id])}`,
      icon: <Dot color={getAccountColor(account)} />,
      title: senderLabel(message.fromName, message.fromEmail, account.id),
      description: message.subject || "(no subject)",
      trailing: formatResultDate(message.date),
      run: () => onOpenMessage(message),
    });
    if (items.length === MAX_MAIL_RESULTS) break;
  }
  return items.length ? [{ id: "mail", label: "Mail", items }] : [];
}
