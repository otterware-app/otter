import type { MailAccount, MessageSummary } from "../../client/types.ts";

export type Person = { email: string; name: string; count: number };

const THREADS_READ = 200;
const PEOPLE_SHOWN = 6;

const sendersOf = (thread: MessageSummary) =>
  thread.threadSenders ?? [{ name: thread.fromName, email: thread.fromEmail }];

function byCountThenName(a: Person, b: Person) {
  if (a.count !== b.count) return b.count - a.count;
  if (a.name === b.name) return 0;
  return a.name < b.name ? -1 : 1;
}

export function frequentSenders(
  threads: MessageSummary[],
  { email: ownEmail, sendAs = [] }: Partial<Pick<MailAccount, "email" | "sendAs">>,
): Person[] {
  const own = new Set([ownEmail, ...sendAs].map((email) => email?.toLowerCase()));
  const people = new Map<string, Person>();
  for (const sender of threads.slice(0, THREADS_READ).flatMap(sendersOf)) {
    const email = sender.email.toLowerCase();
    if (!email || own.has(email)) continue;
    const person = people.get(email);
    if (person) person.count += 1;
    else people.set(email, { email, name: sender.name || sender.email, count: 1 });
  }
  return [...people.values()].sort(byCountThenName).slice(0, PEOPLE_SHOWN);
}
