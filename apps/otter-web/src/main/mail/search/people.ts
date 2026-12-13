import type { MailAccount, MessageSummary } from "@otter/client/mail/types";

export function frequentSenders(
  accountId: string,
  accounts: MailAccount[],
  messages: Pick<MessageSummary, "accountId" | "fromName" | "fromEmail" | "threadSenders">[],
) {
  const own = new Set(
    accounts.flatMap((a) => [a.email, ...(a.sendAs ?? [])].map((e) => e.toLowerCase())),
  );
  const counts = new Map<string, { email: string; name: string; count: number }>();
  const threads = messages
    .filter((row) => row.accountId == null || row.accountId === accountId)
    .slice(0, 150);
  for (const thread of threads) {
    for (const sender of thread.threadSenders ?? [
      { name: thread.fromName, email: thread.fromEmail },
    ]) {
      const email = sender.email?.toLowerCase();
      if (!email || own.has(email)) continue;
      const prev = counts.get(email);
      if (prev) prev.count += 1;
      else counts.set(email, { email, name: sender.name || sender.email, count: 1 });
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 6);
}
