import { mailboxSession } from "@otter/runtime/connections/session";
import { undisturbed } from "@otter/runtime/sql-client";
import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import { backendCache } from "@otter/runtime/cache";
import { ARCHIVE_LABEL_ID, SNOOZED_LABEL_ID } from "@otter/contracts";

import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { evaluate } from "@otter/runtime/effects";
import * as store from "../../storage/mail-store.ts";
import type { MailLabel } from "@otter/contracts/mail-model";
import type { Opened } from "../provider.ts";
import {
  askGraph,
  askGraphAll,
  graphBatch,
  isAccessDenied,
  ok,
  type BatchResponse,
} from "@otter/runtime/connections/graph";
import * as answers from "./answers.ts";

export const FOLDER_PREFIX = "folder:";
export const CATEGORY_PREFIX = "category:";

const WELL_KNOWN = [
  "inbox",
  "sentitems",
  "drafts",
  "deleteditems",
  "junkemail",
  "archive",
  "outbox",
  "conversationhistory",
  "syncissues",
  "scheduled",
  "recoverableitemsdeletions",
  "recoverableitemspurges",
  "recoverableitemsversions",
] as const;
type WellKnown = (typeof WELL_KNOWN)[number];

const SYSTEM_LABEL: Partial<Record<WellKnown, string>> = {
  inbox: "INBOX",
  sentitems: "SENT",
  drafts: "DRAFT",
  deleteditems: "TRASH",
  junkemail: "SPAM",
  archive: ARCHIVE_LABEL_ID,
  scheduled: SNOOZED_LABEL_ID,
};

const RECOVERABLE: WellKnown[] = [
  "recoverableitemsdeletions",
  "recoverableitemspurges",
  "recoverableitemsversions",
];

// Deleted mail Graph can still read: a message found there was deleted, not moved.
const SKIPPED: WellKnown[] = ["outbox", "conversationhistory", "syncissues", ...RECOVERABLE];

export const MASTER_CATEGORIES = "/me/outlook/masterCategories";
export const FLAG_LABELS = ["UNREAD", "STARRED", "IMPORTANT"];

const folder = S.Struct({
  id: S.String,
  name: S.String,
  parentId: S.NullOr(S.String),
  unread: S.Finite,
  total: S.Finite,
  labelId: S.NullOr(S.String),
});
export type Folder = typeof folder.Type;

const mailbox = S.Struct({
  wellKnown: S.Record(recordKey, S.String).check(
    S.makeFilter((value) =>
      Object.keys(value).every((key) => WELL_KNOWN.some((name) => name === key)),
    ),
  ),
  folders: S.mutable(S.Array(folder)),
  categories: S.mutable(S.Array(S.Struct({ name: S.String, color: S.String }))),
});
const decodeMailbox = S.decodeUnknownOption(S.fromJsonString(mailbox));

export type Mailbox = typeof mailbox.Type;

function savedMailbox(saved: string): Mailbox | null {
  return Option.getOrNull(decodeMailbox(saved));
}

const mailboxes = backendCache(() => new Map<string, Mailbox>());
const key = (accountId: string) => `outlookMailbox:${accountId}`;

export function mailboxOf(accountId: string): Mailbox | null {
  return mailboxes().get(accountId) ?? null;
}
export const loadMailbox = Effect.fnUntraced(function* (accountId: string) {
  const known = mailboxes().get(accountId);
  if (known) return known;
  const saved = yield* store.getKv(key(accountId));
  const read = saved ? savedMailbox(saved) : null;
  if (read) mailboxes().set(accountId, read);
  return read;
}, undisturbed);

export function forgetFolders(accountId: string): void {
  mailboxes().delete(accountId);
  recoverableRetry().delete(accountId);
}

const FOLDER_FIELDS =
  "id,displayName,parentFolderId,childFolderCount,unreadItemCount,totalItemCount";

/**
 * A folder's subfolders as last listed, standing in for a listing Outlook
 * refused: their mail isn't taken for deleted, their labels and paths follow
 * the parent, and their counts are the cache's, which sync keeps current
 * (one in Trash or Junk shares the label's count, so it adds none).
 */
const lastListed = Effect.fnUntraced(function* (
  accountId: string,
  mailbox: Mailbox | null,
  parent: string,
) {
  const parentName = mailbox?.folders.find((f) => f.id === parent)?.name;
  return yield* Effect.forEach(
    (mailbox?.folders ?? []).filter((f) => f.parentId === parent),
    Effect.fnUntraced(function* (f: Folder) {
      const own = f.labelId?.startsWith(FOLDER_PREFIX);
      return {
        id: f.id,
        displayName:
          parentName && f.name.startsWith(`${parentName}/`)
            ? f.name.slice(parentName.length + 1)
            : f.name,
        childFolderCount: mailbox!.folders.filter((c) => c.parentId === f.id).length,
        unreadItemCount: own ? yield* store.countUnreadForLabel(accountId, f.labelId!) : 0,
        totalItemCount: own ? yield* store.countMessagesForLabel(accountId, f.labelId!) : 0,
      };
    }),
  );
});

const recoverableRetry = backendCache(() => new Map<string, number>());

type Asked = { accountId: string; opened?: Opened };
const RECOVERABLE_RETRY_MS = 60 * 60_000;

const readWithId = S.decodeUnknownOption(answers.withId);
const idIn = (answer: BatchResponse | undefined) =>
  answer && ok(answer) ? Option.getOrUndefined(readWithId(answer.body))?.id : undefined;

const findWellKnown = Effect.fnUntraced(function* (
  { accountId, opened }: Asked,
  names: readonly WellKnown[],
) {
  const answered = yield* graphBatch(
    accountId,
    names.map((name) => ({ method: "GET", url: `/me/mailFolders/${name}?$select=id` })),
    { opened },
  );
  const found: Partial<Record<WellKnown, string>> = {};
  names.forEach((name, i) => {
    const id = idIn(answered[i]);
    if (id) found[name] = id;
  });
  return found;
});

/** The well-known folders this mailbox had, and those it may have gained since. */
const wellKnownSince = Effect.fnUntraced(function* (asked: Asked, known: Mailbox["wellKnown"]) {
  const { accountId, opened } = asked;
  const wellKnown = { ...known };
  // A mailbox without an Archive gets one when mail is first archived (by Outlook too).
  if (!known.archive) {
    const path = "/me/mailFolders/archive?$select=id";
    const archive = yield* askGraph(answers.withId, accountId, path, { opened }).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (archive) wellKnown.archive = archive.id;
  }
  const missing = RECOVERABLE.filter((name) => !known[name]);
  const looksForMissing =
    missing.length > 0 && Date.now() >= (recoverableRetry().get(accountId) ?? 0);
  if (looksForMissing) {
    Object.assign(
      wellKnown,
      yield* findWellKnown(asked, missing).pipe(Effect.orElseSucceed(() => ({}))),
    );
  }
  return { wellKnown, triedRecoverable: looksForMissing };
});

const listFolders = Effect.fnUntraced(function* (
  { accountId, opened }: Asked,
  previous: Mailbox | null,
  wellKnown: Mailbox["wellKnown"],
) {
  const roleOf = new Map<string, WellKnown>();
  for (const name of WELL_KNOWN) {
    const id = wellKnown[name];
    if (id) roleOf.set(id, name);
  }
  const childrenOf = (parent: string | null) =>
    askGraphAll(
      answers.folder,
      accountId,
      parent
        ? `/me/mailFolders/${parent}/childFolders?$top=100&$select=${FOLDER_FIELDS}`
        : `/me/mailFolders?$top=100&$select=${FOLDER_FIELDS}`,
      { opened },
    ).pipe(
      Effect.catch((error) =>
        !parent || !isAccessDenied(error)
          ? Effect.fail(error)
          : lastListed(accountId, previous, parent),
      ),
    );
  const folders: Folder[] = [];
  const visit = Effect.fnUntraced(function* (
    parent: string | null,
    parentPath: string,
    inherited: string | null,
  ): Effect.fn.Return<void, Error> {
    for (const child of yield* childrenOf(parent)) {
      const role = roleOf.get(child.id);
      if (role && SKIPPED.includes(role)) continue;
      const path = parentPath ? `${parentPath}/${child.displayName}` : child.displayName;
      const labelId =
        inherited ?? (role ? (SYSTEM_LABEL[role] ?? null) : `${FOLDER_PREFIX}${child.id}`);
      folders.push({
        id: child.id,
        name: path,
        parentId: parent,
        unread: child.unreadItemCount ?? 0,
        total: child.totalItemCount ?? 0,
        labelId,
      });
      if ((child.childFolderCount ?? 0) > 0) {
        const keep = labelId === "TRASH" || labelId === "SPAM" ? labelId : null;
        yield* visit(child.id, path, keep);
      }
    }
  });
  yield* visit(null, "", null);
  const order = (f: Folder) =>
    f.id === wellKnown.inbox ? 0 : f.labelId === "SPAM" ? 2 : f.labelId === "TRASH" ? 3 : 1;
  return folders.sort((a, b) => order(a) - order(b));
});

export const readMailbox = Effect.fnUntraced(function* (
  accountId: string,
  opened?: Opened,
  assertActive?: () => void,
): Effect.fn.Return<Mailbox, Error> {
  const asked = { accountId, opened };
  const owner = mailboxSession(accountId);
  const previous = yield* loadMailbox(accountId);
  const { wellKnown, triedRecoverable } = previous?.wellKnown.inbox
    ? yield* wellKnownSince(asked, previous.wellKnown)
    : { wellKnown: yield* findWellKnown(asked, WELL_KNOWN), triedRecoverable: false };
  if (!wellKnown.inbox)
    return yield* Effect.fail(new Error("Outlook didn't say where this mailbox's inbox is."));
  const folders = yield* listFolders(asked, previous, wellKnown);
  const { value = [] } = yield* askGraph(answers.categories, accountId, MASTER_CATEGORIES, {
    opened,
  }).pipe(Effect.orElseSucceed(() => ({ value: [] })));
  return yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      if (assertActive) yield* evaluate(assertActive);

      const categories = value.map((c) => ({ name: c.displayName, color: c.color ?? "none" }));
      const mailbox: Mailbox = { wellKnown, folders, categories };
      yield* store.setKv(key(accountId), JSON.stringify(mailbox));
      mailboxes().set(accountId, mailbox);
      if (triedRecoverable) recoverableRetry().set(accountId, Date.now() + RECOVERABLE_RETRY_MS);
      return mailbox;
    }),
  );
});

export const ensureMailbox = (accountId: string): Effect.Effect<Mailbox, Error> =>
  Effect.gen(function* () {
    const known = yield* loadMailbox(accountId);
    return known ?? (yield* readMailbox(accountId));
  });

export function folderById(accountId: string, id: string): Folder | undefined {
  return mailboxOf(accountId)?.folders.find((f) => f.id === id);
}

/** Mailboxes without an Archive folder yet: Graph makes it on first use, by its name. */
export const wellKnownId = (accountId: string, name: WellKnown) =>
  Effect.map(ensureMailbox(accountId), ({ wellKnown }) => wellKnown[name] ?? name);

export function folderLabel(accountId: string, folderId: string | undefined): string | null {
  if (!folderId) return null;
  const mailbox = mailboxOf(accountId);
  const folder = mailbox?.folders.find((f) => f.id === folderId);
  if (folder) return folder.labelId;
  const role = Object.entries(mailbox?.wellKnown ?? {}).find(([, id]) => id === folderId)?.[0];
  if (role) return SYSTEM_LABEL[role as WellKnown] ?? null;
  return `${FOLDER_PREFIX}${folderId}`;
}

export function isSyncedFolder(accountId: string, folderId: string | undefined): boolean {
  const mailbox = mailboxOf(accountId);
  if (!folderId || !mailbox) return true;
  return !SKIPPED.some((name) => mailbox.wellKnown[name] === folderId);
}

/**
 * Whether mail in this folder is still in the mailbox. Graph reads deleted mail by
 * its immutable id too, from Recoverable Items: folders outside the mailbox's own,
 * some of which Outlook won't name.
 */
export function inMailbox(accountId: string, folderId: string | undefined): boolean {
  const mailbox = mailboxOf(accountId);
  if (!folderId || !mailbox) return true;
  if (mailbox.folders.some((f) => f.id === folderId)) return true;
  const role = (Object.keys(mailbox.wellKnown) as WellKnown[]).find(
    (name) => mailbox.wellKnown[name] === folderId,
  );
  return role !== undefined && !RECOVERABLE.includes(role);
}

/** inMailbox, listing the folders again first for one made since the last listing. */
export const stillInMailbox = (
  accountId: string,
  folderId: string | undefined,
  opened?: Opened,
): Effect.Effect<boolean, Error> =>
  Effect.suspend(() =>
    inMailbox(accountId, folderId)
      ? Effect.succeed(true)
      : Effect.map(readMailbox(accountId, opened), () => inMailbox(accountId, folderId)),
  );

export function folderOfLabel(
  accountId: string,
  labelId: string,
): Effect.Effect<string | null, Error> {
  if (labelId.startsWith(FOLDER_PREFIX)) return Effect.succeed(labelId.slice(FOLDER_PREFIX.length));
  const role = WELL_KNOWN.find((name) => SYSTEM_LABEL[name] === labelId);
  return role ? wellKnownId(accountId, role) : Effect.succeed(null);
}

export const categoryLabel = (name: string) => `${CATEGORY_PREFIX}${name}`;
export const categoryOf = (labelId: string): string | null =>
  labelId.startsWith(CATEGORY_PREFIX) ? labelId.slice(CATEGORY_PREFIX.length) : null;

const PRESETS: Record<string, string> = {
  preset0: "#e74856",
  preset1: "#ff8c00",
  preset2: "#ab7b5d",
  preset3: "#fff100",
  preset4: "#47d041",
  preset5: "#30c6cc",
  preset6: "#73aa24",
  preset7: "#4cb4ff",
  preset8: "#8764b8",
  preset9: "#f495bf",
  preset10: "#4b7a9e",
  preset11: "#2d4250",
  preset12: "#a0aeb2",
  preset13: "#6b7b81",
  preset14: "#1f1f1f",
  preset15: "#a4262c",
  preset16: "#ca5010",
  preset17: "#8e562e",
  preset18: "#c19c00",
  preset19: "#0b6a0b",
  preset20: "#038387",
  preset21: "#5c7e10",
  preset22: "#004e8c",
  preset23: "#5c2e91",
  preset24: "#9b1c54",
};

const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.replace("#", "").padEnd(6, "0").slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

function textOn(hex: string): string {
  const [r, g, b] = rgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? "#1f1f1f" : "#ffffff";
}

export function presetColor(
  preset: string,
): { backgroundColor: string; textColor: string } | undefined {
  const hex = PRESETS[preset];
  return hex ? { backgroundColor: hex, textColor: textOn(hex) } : undefined;
}

export function nearestPreset(hex: string): string {
  const [r, g, b] = rgb(hex);
  let best = "preset7";
  let bestDistance = Infinity;
  for (const [preset, value] of Object.entries(PRESETS)) {
    const [r2, g2, b2] = rgb(value);
    const distance = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2;
    if (distance < bestDistance) [best, bestDistance] = [preset, distance];
  }
  return best;
}

export const labelsOf = Effect.fnUntraced(function* (accountId: string, mailbox: Mailbox) {
  const labels: MailLabel[] = [];
  const seen = new Set<string>();
  for (const folder of mailbox.folders) {
    if (!folder.labelId) continue;
    const system = !folder.labelId.startsWith(FOLDER_PREFIX);
    const existing = labels.find((l) => l.id === folder.labelId);
    if (existing) {
      existing.unread = (existing.unread ?? 0) + folder.unread;
      existing.total = (existing.total ?? 0) + folder.total;
      continue;
    }
    seen.add(folder.labelId);
    labels.push({
      id: folder.labelId,
      name: system ? folder.labelId : folder.name,
      type: system ? "system" : "user",
      unread: folder.unread,
      total: folder.total,
    });
  }
  for (const id of FLAG_LABELS) {
    labels.push({ id, name: id, type: "system", ...(yield* store.countLabel(accountId, id)) });
  }
  for (const category of mailbox.categories) {
    const id = categoryLabel(category.name);
    if (seen.has(id)) continue;
    seen.add(id);
    labels.push({
      id,
      name: category.name,
      type: "user",
      ...(yield* store.countLabel(accountId, id)),
      color: presetColor(category.color),
    });
  }
  return labels;
});

export function labelsFor(
  accountId: string,
  message: {
    parentFolderId?: string;
    isDraft?: boolean;
    isRead?: boolean;
    flag?: { flagStatus?: string } | null;
    importance?: string;
    categories?: string[];
  },
): string[] {
  const labels: string[] = [];
  const folder = folderLabel(accountId, message.parentFolderId);
  if (folder) labels.push(folder);
  // A draft moved out of Drafts (to Deleted Items, say) is still unsent, as in Gmail.
  if (message.isDraft && folder !== "DRAFT") labels.push("DRAFT");
  if (message.isRead === false) labels.push("UNREAD");
  if (message.flag?.flagStatus === "flagged") labels.push("STARRED");
  if (message.importance === "high") labels.push("IMPORTANT");
  for (const category of message.categories ?? []) labels.push(categoryLabel(category));
  return labels;
}

export function skippedFolderIds(accountId: string): string[] {
  const mailbox = mailboxOf(accountId);
  return SKIPPED.flatMap((name) => mailbox?.wellKnown[name] ?? []);
}
