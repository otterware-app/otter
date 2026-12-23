import * as Clock from "effect/Clock";
/**
 * Listing and searching on the server: pages of message ids for a label
 * (lists page past the cache while the backfill fills it), and search with
 * Outlook's own engine (KQL), Gmail's common operators translated:
 * `from:`, `to:`, `cc:` (`me` too), `subject:`, `has:attachment`, `after:`/`before:`,
 * `newer_than:`/`older_than:`, `in:` a folder. What KQL can't say (`is:unread`,
 * `is:starred`, a category) is checked on each result.
 */

import * as Effect from "effect/Effect";
import { ARCHIVE_LABEL_ID, SNOOZED_LABEL_ID } from "@otter/contracts";

import { categoryOf, folderOfLabel, isSyncedFolder, labelsFor } from "./folders.ts";
import { askGraph, pageOf } from "@otter/runtime/connections/graph";
import type { FoundMail } from "../provider.ts";
import * as answers from "./answers.ts";
import { isRegularId, toImmutableIds } from "./messages.ts";

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;

function filterFor(labelId: string): string | null {
  if (labelId === "UNREAD") return "isRead eq false";
  if (labelId === "STARRED") return "flag/flagStatus eq 'flagged'";
  if (labelId === "IMPORTANT") return "importance eq 'high'";
  const category = categoryOf(labelId);
  return category !== null ? `categories/any(c:c eq ${quote(category)})` : null;
}

const messagesIn = (folder: string | null) =>
  folder ? `/me/mailFolders/${encodeURIComponent(folder)}/messages` : "/me/messages";

const folderAmong = Effect.fnUntraced(function* (accountId: string, labelIds: string[]) {
  for (const labelId of labelIds) {
    const folder = yield* folderOfLabel(accountId, labelId);
    if (folder) return folder;
  }
  return null;
});

const listing = pageOf(answers.message);

export const listIds = Effect.fnUntraced(function* (
  accountId: string,
  params: { labelIds?: string[]; pageToken?: string; maxResults?: number },
) {
  let url = params.pageToken;
  if (!url) {
    const labelIds = params.labelIds ?? [];
    const filters = labelIds.map(filterFor).filter((f): f is string => f !== null);
    const query = new URLSearchParams({
      $select: "id,parentFolderId",
      $top: String(Math.min(params.maxResults ?? 100, 500)),
    });
    if (filters.length > 0) query.set("$filter", filters.join(" and "));
    else
      query.set(
        "$orderby",
        labelIds.includes("DRAFT") ? "lastModifiedDateTime desc" : "receivedDateTime desc",
      );
    url = `${messagesIn(yield* folderAmong(accountId, labelIds))}?${query.toString()}`;
  }
  const page = yield* askGraph(listing, accountId, url);
  return {
    ids: (page.value ?? [])
      .filter((m) => isSyncedFolder(accountId, m.parentFolderId))
      .map((m) => m.id),
    nextPageToken: page["@odata.nextLink"],
  };
});

type Operator = { key: string; value: string; negated: boolean };

const SYSTEM_LABELS = new Map(
  Object.entries({
    inbox: "INBOX",
    sent: "SENT",
    draft: "DRAFT",
    drafts: "DRAFT",
    spam: "SPAM",
    junk: "SPAM",
    trash: "TRASH",
    archive: ARCHIVE_LABEL_ID,
    snoozed: SNOOZED_LABEL_ID,
    starred: "STARRED",
    flagged: "STARRED",
    unread: "UNREAD",
    important: "IMPORTANT",
  }),
);

const DAY_MS = 86_400_000;
const AGE_DAYS: Record<string, number> = { d: 1, w: 7, m: 30, y: 365 };
const slug = (name: string) => name.toLowerCase().replace(/[\s/]+/g, "-");
const day = (time: number) => new Date(time).toISOString().slice(0, 10);
/** KQL takes words and quoted phrases; quotes inside a value would end it. */
const term = (value: string) =>
  /\s/.test(value) ? `"${value.replace(/"/g, "")}"` : value.replace(/"/g, "");

function parse(q: string): { ops: Operator[]; text: string } {
  const ops = [...q.matchAll(/(^|\s)(-?)([a-z_]+):("[^"]*"|\S+)/gi)].map((m) => {
    const op = {
      key: m[3].toLowerCase(),
      value: m[4].replace(/^"|"$/g, ""),
      negated: m[2] === "-",
    };
    return op.key === "is" && op.value.toLowerCase() === "read"
      ? { ...op, value: "unread", negated: !op.negated }
      : op;
  });
  const text = q
    .replace(/(^|\s)-?[a-z_]+:("[^"]*"|\S+)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { ops, text };
}

function kql(accountId: string, op: Operator, now: number): string | null {
  const value = op.value;
  switch (op.key) {
    case "from":
    case "to":
    case "cc":
    case "bcc":
      return `${op.key}:${term(value.toLowerCase() === "me" ? accountId : value)}`;
    case "subject":
      return `${op.key}:${term(value)}`;
    case "has":
      return value.toLowerCase() === "attachment" ? "hasattachments:true" : null;
    case "after":
    case "before": {
      const time = new Date(value.replace(/\//g, "-")).getTime();
      if (Number.isNaN(time)) return null;
      return `received${op.key === "after" ? ">=" : "<"}${day(time)}`;
    }
    case "newer_than":
    case "older_than": {
      const age = /^(\d+)([dwmy])$/i.exec(value);
      if (!age) return null;
      const cutoff = now - Number(age[1]) * AGE_DAYS[age[2].toLowerCase()] * DAY_MS;
      return `received${op.key === "newer_than" ? ">=" : "<"}${day(cutoff)}`;
    }
    default:
      return null;
  }
}

function labelOf(op: Operator, labels: { id: string; name: string }[]): string | null {
  const value = op.value.toLowerCase();
  const system = op.key === "in" || op.key === "is" ? SYSTEM_LABELS.get(value) : undefined;
  if (system) return system;
  if (op.key !== "in" && op.key !== "label") return null;
  return (
    labels.find((l) => slug(l.name) === slug(value) || l.id.toLowerCase() === value)?.id ?? null
  );
}

type Wanted = { op: Operator; label: string };

function searchUrl(
  accountId: string,
  { ops, text }: ReturnType<typeof parse>,
  wanted: Wanted[],
  folder: string | null,
  maxResults: number,
  now: number,
): string {
  const terms = [
    ...text.split(" ").filter(Boolean).map(term),
    ...ops.flatMap((op) => {
      const t = kql(accountId, op, now);
      return t ? [op.negated ? `NOT ${t}` : t] : [];
    }),
  ];
  const query = new URLSearchParams({
    $select: "id,conversationId,parentFolderId,isRead,flag,importance,categories",
    $top: String(maxResults),
  });
  const filters = wanted.flatMap(({ op, label }) => {
    const f = op.negated ? null : filterFor(label);
    return f ? [f] : [];
  });
  if (terms.length > 0) query.set("$search", `"${terms.join(" ").replace(/"/g, '\\"')}"`);
  // Graph can't search and filter at once: filter only when there's nothing to search.
  else if (filters.length > 0) query.set("$filter", filters.join(" and "));
  else query.set("$orderby", "receivedDateTime desc");
  return `${messagesIn(folder)}?${query.toString()}`;
}

export const search = Effect.fnUntraced(function* (
  accountId: string,
  q: string,
  pageToken: string | undefined,
  maxResults: number,
  labels: { id: string; name: string }[],
): Effect.fn.Return<FoundMail, Error> {
  const parsed = parse(q);
  const wanted = parsed.ops
    .map((op) => ({ op, label: labelOf(op, labels) }))
    .filter((x): x is Wanted => x.label !== null);
  const folder = yield* folderAmong(
    accountId,
    wanted.filter(({ op }) => !op.negated).map(({ label }) => label),
  );
  const url =
    pageToken ||
    searchUrl(accountId, parsed, wanted, folder, maxResults, yield* Clock.currentTimeMillis);
  const page = yield* askGraph(listing, accountId, url);
  let refs = (page.value ?? [])
    .filter((message) => {
      if (!isSyncedFolder(accountId, message.parentFolderId)) return false;
      const has = new Set(labelsFor(accountId, message));
      return wanted.every(({ op, label }) => {
        if (label === folder && !op.negated) return true;
        return has.has(label) !== op.negated;
      });
    })
    .map((message) => ({ id: message.id, threadId: message.conversationId || message.id }));
  const regular = refs.filter((r) => isRegularId(r.id)).map((r) => r.id);
  if (regular.length > 0) {
    const immutable = yield* toImmutableIds(accountId, regular);
    refs = refs.flatMap((r) => {
      if (!isRegularId(r.id)) return [r];
      const id = immutable.get(r.id);
      return id ? [{ ...r, id }] : [];
    });
  }
  const next = page["@odata.nextLink"];
  return {
    refs,
    nextPageToken: next,
    resultSizeEstimate: refs.length + (next ? maxResults : 0),
  };
});
