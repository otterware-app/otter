import { ALL_MAIL_LABEL_ID, type MessageSummary } from "@otter/contracts/mail-model";
import {
  type MailboxScope,
  NOT_SPAM_TRASH,
  scopeWhere,
  type ScopedRule,
  rulesWhere,
  HAS_LABEL,
} from "./scope.ts";
import { getDb } from "./database.ts";
import { stmt } from "@otter/runtime/sqlite";
import { SUMMARY_COLUMNS, type MessageRow, rowToSummary } from "./rows.ts";

function toFtsMatch(query: string, columns?: readonly string[]): string | null {
  const tokens = query
    .split(/\s+/)
    .map((t) => t.replace(/"/g, ""))
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  const expr = tokens.map((t, i) => `"${t}"${i === tokens.length - 1 ? "*" : ""}`).join(" ");
  return columns?.length ? `{${columns.join(" ")}} : (${expr})` : expr;
}

const FREE_TEXT_FTS_COLUMNS = ["subject", "fromName", "fromEmail", "snippet", "bodyText"] as const;

const RECIPIENT_FTS_COLUMNS = ["toField", "cc"] as const;

export type SearchScope = {
  excludeAccounts?: string[];
  /** Also match operator-only searches whose predicate runs on the candidates. */
  postFilter?: boolean;
  labelId?: string;
  mailbox?: MailboxScope;
  rules?: ScopedRule[];
  recipientQuery?: string;
  unread?: boolean;
  starred?: boolean;
  important?: boolean;
  hasAttachments?: boolean;
  withinDays?: number;
  includeSpamTrash?: boolean;
};

type SearchPage = { messages: MessageSummary[]; hasMore: boolean };
type Condition = { clause: string; params: (string | number)[] };

const when = (applies: unknown, clause: string): Condition[] =>
  applies ? [{ clause, params: [] }] : [];
const whenGiven = (
  value: string | number | false | null | undefined,
  clause: string,
): Condition[] => (value ? [{ clause, params: [value] }] : []);

const FTS_MATCH = "m.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)";
const DAY_MS = 86_400_000;

const FROM_MESSAGES = "messages m";
const FROM_DRAFT_LABEL_INDEX =
  "message_labels d CROSS JOIN messages m ON m.accountId = d.accountId AND m.id = d.messageId";
const DRAFT_IN_THREAD_COLUMN = ` , EXISTS (SELECT 1 FROM messages other WHERE other.accountId=m.accountId
      AND other.threadId=m.threadId AND other.id<>m.id AND NOT EXISTS
      (SELECT 1 FROM message_labels ml WHERE ml.accountId=other.accountId AND ml.messageId=other.id AND ml.labelId='DRAFT')) AS draftInThread`;

const FILTERS = [
  "postFilter",
  "labelId",
  "unread",
  "starred",
  "important",
  "hasAttachments",
  "withinDays",
  "includeSpamTrash",
] as const satisfies (keyof SearchScope)[];

type SearchRow = MessageRow & { draftInThread?: number };

const rowToSearchSummary = (row: SearchRow): MessageSummary =>
  row.draftInThread ? { ...rowToSummary(row), draftInThread: true } : rowToSummary(row);

const searchesDraftsOnly = ({ rules, labelId }: SearchScope): boolean =>
  rules ? rules.every((rule) => rule.allOf.includes("DRAFT")) : labelId === "DRAFT";

const accountConditions = (
  accountId: string | null,
  { excludeAccounts }: SearchScope,
): Condition[] => [
  ...whenGiven(accountId, "m.accountId = ?"),
  ...whenGiven(
    excludeAccounts?.length && JSON.stringify(excludeAccounts),
    "m.accountId NOT IN (SELECT value FROM json_each(?))",
  ),
];

const mailboxConditions = ({ labelId, mailbox }: SearchScope): Condition[] =>
  mailbox ? [scopeWhere(labelId, mailbox)] : [];

function viewConditions({ rules, labelId, includeSpamTrash }: SearchScope): Condition[] {
  if (rules) {
    const { clause, params } = rulesWhere(rules);
    return [{ clause: `(${clause})`, params }];
  }
  const hidesSpamTrash = !includeSpamTrash && labelId !== "SPAM" && labelId !== "TRASH";
  return [
    ...whenGiven(labelId !== ALL_MAIL_LABEL_ID && labelId, HAS_LABEL),
    ...when(hidesSpamTrash, NOT_SPAM_TRASH),
  ];
}

function filterConditions(scope: SearchScope): Condition[] {
  const { unread, starred, important, hasAttachments, withinDays } = scope;
  return [
    ...when(unread, "m.unread = 1"),
    ...when(starred, "m.starred = 1"),
    ...whenGiven(important && "IMPORTANT", HAS_LABEL),
    ...when(hasAttachments, "m.hasAttachments = 1"),
    ...whenGiven(withinDays && Date.now() - withinDays * DAY_MS, "m.date >= ?"),
  ];
}

const draftConditions = ({ rules }: SearchScope): Condition[] => [
  ...when(true, "d.labelId = 'DRAFT'"),
  ...whenGiven(
    rules && JSON.stringify(rules.map((rule) => rule.accountId)),
    "d.accountId IN (SELECT value FROM json_each(?))",
  ),
];

export function searchMessages(
  queryText: string,
  accountId: string | null,
  offset: number,
  limit: number,
  scope: SearchScope = {},
): SearchPage {
  const { rules } = scope;
  const drafts = searchesDraftsOnly(scope);
  const text = toFtsMatch(
    queryText,
    drafts ? [...FREE_TEXT_FTS_COLUMNS, ...RECIPIENT_FTS_COLUMNS] : FREE_TEXT_FTS_COLUMNS,
  );
  const recipients = toFtsMatch(scope.recipientQuery ?? "", RECIPIENT_FTS_COLUMNS);
  const narrowed = text || recipients || rules || FILTERS.some((filter) => scope[filter]);
  if (!narrowed || rules?.length === 0) return { messages: [], hasMore: false };

  const conditions = [
    ...whenGiven(text, FTS_MATCH),
    ...whenGiven(recipients, FTS_MATCH),
    ...accountConditions(accountId, scope),
    ...viewConditions(scope),
    ...mailboxConditions(scope),
    ...filterConditions(scope),
    ...(drafts ? draftConditions(scope) : []),
  ];
  const source = drafts ? FROM_DRAFT_LABEL_INDEX : FROM_MESSAGES;
  const where = conditions.map(({ clause }) => clause).join(" AND ") || "1";
  const rows = stmt(
    getDb(),
    `
      SELECT ${SUMMARY_COLUMNS}${drafts ? DRAFT_IN_THREAD_COLUMN : ""} FROM ${source}
      WHERE ${where}
      ORDER BY m.date DESC, m.rowid DESC
      LIMIT ? OFFSET ?
    `,
  ).all(...conditions.flatMap(({ params }) => params), limit + 1, offset) as unknown as SearchRow[];
  return { messages: rows.slice(0, limit).map(rowToSearchSummary), hasMore: rows.length > limit };
}
