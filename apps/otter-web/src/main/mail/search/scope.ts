export function searchOwner(profile: string | undefined, accounts: string[]) {
  return JSON.stringify([profile, [...accounts].sort()]);
}

export function searchAccounts(accounts: string[], selected: string[]) {
  const available = selected.filter((id) => accounts.includes(id));
  return available.length ? [...new Set(available)] : accounts;
}

// A pending debounce can still hold text from a previous input, mailbox, or profile.
export function settledQuery(text: string, debounced: string, committed?: string) {
  return text === debounced || text === committed ? text : "";
}
