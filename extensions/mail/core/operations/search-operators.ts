import type { MessageSummary } from "@otter/contracts/mail-model";
import type { MailLabel } from "@otter/contracts/mail-model";

const SYSTEM_LABELS = new Map(
  Object.entries({
    inbox: "INBOX",
    sent: "SENT",
    draft: "DRAFT",
    drafts: "DRAFT",
    spam: "SPAM",
    junk: "SPAM",
    trash: "TRASH",
    starred: "STARRED",
    flagged: "STARRED",
    unread: "UNREAD",
    important: "IMPORTANT",
  }),
);
const DAY_MS = 86_400_000;
const AGE_MS: Record<string, number> = {
  d: DAY_MS,
  w: 7 * DAY_MS,
  m: 30 * DAY_MS,
  y: 365 * DAY_MS,
};
const slug = (name: string) => name.toLowerCase().replace(/[\s/]+/g, "-");

type Operator = { key: string; value: string; negated: boolean };

export function operatorsOf(q: string): Operator[] {
  return [...q.matchAll(/(^|\s)(-?)([a-z_]+):("[^"]*"|\S+)/gi)].map((m) => ({
    key: m[3].toLowerCase(),
    value: m[4].replace(/^"|"$/g, "").toLowerCase(),
    negated: m[2] === "-",
  }));
}

export function labelOf(_accountId: string, op: Operator, labels: MailLabel[] = []): string | null {
  if (op.key === "in" || op.key === "is") {
    const system = SYSTEM_LABELS.get(op.value);
    if (system) return system;
  }
  if (op.key !== "in" && op.key !== "label") return null;
  const label = labels.find(
    (l) => slug(l.name) === slug(op.value) || l.id.toLowerCase() === op.value,
  );
  return label?.id ?? null;
}

type Judge = (
  message: MessageSummary,
  op: Operator,
  accountId: string,
  labels: MailLabel[],
  now: number,
) => boolean;

const contains = (text: string | undefined, part: string): boolean =>
  text?.toLowerCase().includes(part) ?? false;
const addressOf = (op: Operator, accountId: string) =>
  op.value === "me" ? accountId.toLowerCase() : op.value;
const threadLabels = (m: MessageSummary) =>
  m.threadLabelIds?.length ? m.threadLabelIds : m.labelIds;

const isUnread = (m: MessageSummary) => Boolean(m.threadUnread ?? m.unread);
const isStarred = (m: MessageSummary) =>
  Boolean(m.threadStarred ?? m.starred) || threadLabels(m).includes("STARRED");

const STATES = new Map<string, (m: MessageSummary) => boolean>([
  ["anywhere", () => true],
  ["read", (m) => !isUnread(m)],
  ["unread", isUnread],
  ["starred", isStarred],
  ["flagged", isStarred],
]);

const hasStateOrLabel: Judge = (m, op, accountId, labels) => {
  const inState = STATES.get(op.value);
  if (inState) return inState(m);
  const label = labelOf(accountId, op, labels);
  return label !== null && threadLabels(m).includes(label);
};

const names =
  (textsOf: (m: MessageSummary) => (string | undefined)[]): Judge =>
  (m, op, accountId) =>
    textsOf(m).some((text) => contains(text, addressOf(op, accountId)));
const senders = (m: MessageSummary) => [
  m.fromName,
  m.fromEmail,
  ...(m.threadSenders ?? []).flatMap((s) => [s.name, s.email]),
];
const recipients = (m: MessageSummary) => [m.to, m.cc];

const ageCutoff = (value: string, now: number): number => {
  const age = /^(\d+)([dwmy])$/.exec(value);
  return age ? now - Number(age[1]) * AGE_MS[age[2]] : NaN;
};
const day = (value: string) => new Date(value.replace(/\//g, "-")).getTime();
const dated =
  (
    timeOf: (value: string, now: number) => number,
    compare: (date: number, time: number) => boolean,
  ): Judge =>
  (m, op, _accountId, _labels, now) => {
    const time = timeOf(op.value, now);
    return Number.isNaN(time) || compare(m.date, time);
  };

const JUDGES = new Map<string, Judge>([
  ["in", hasStateOrLabel],
  ["label", hasStateOrLabel],
  ["is", hasStateOrLabel],
  ["from", names(senders)],
  ["to", names(recipients)],
  ["cc", names(recipients)],
  ["subject", (m, op) => contains(m.subject, op.value)],
  ["has", (m, op) => op.value !== "attachment" || m.hasAttachments],
  ["older_than", dated(ageCutoff, (date, time) => date < time)],
  ["newer_than", dated(ageCutoff, (date, time) => date > time)],
  ["after", dated(day, (date, time) => date >= time)],
  ["before", dated(day, (date, time) => date < time)],
]);

export function matches(
  accountId: string,
  m: MessageSummary,
  op: Operator,
  labels: MailLabel[],
  now: number,
): boolean {
  return JUDGES.get(op.key)?.(m, op, accountId, labels, now) ?? true;
}

export function freeText(q: string): string {
  return q
    .replace(/(^|\s)-?[a-z_]+:("[^"]*"|\([^)]*\)|\S+)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}
