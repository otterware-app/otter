import type { Feed } from "../../shared/api";
export type BankWait = {
  workspace: string;
  bank: Feed["bank"];
  before: Feed[];
  accountId?: string;
  tab: string | null;
};

export function bankConnected(wait: BankWait, feeds: Feed[]) {
  return feeds.some((feed) => {
    if (
      feed.status !== "connected" ||
      feed.bank.name !== wait.bank.name ||
      feed.bank.country !== wait.bank.country
    )
      return false;
    if (wait.accountId && feed.accountId !== wait.accountId) return false;
    const previous = wait.before.find((item) => item.id === feed.id);
    return !previous || previous.status !== "connected" || previous.validUntil !== feed.validUntil;
  });
}
