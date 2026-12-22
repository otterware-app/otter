import { evaluate } from "@otter/runtime/effects";
import { undisturbed } from "@otter/runtime/sql-client";
import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { ARCHIVE_LABEL_ID } from "@otter/contracts";

import { getAccount } from "@otter/runtime/connections/account-store";
import { ownAddress } from "@otter/shared/mail-address";
import type { ImapClient } from "../../protocols/index.ts";
import type { LabelChange } from "../provider.ts";
import { ensureFolder, parseMessageId, type Folder, type Folders, type Role } from "./folders.ts";
import * as store from "../../storage/mail-store.ts";

export type Row = { id: string; labelIds: string[] };

type MoveRequest = {
  accountId: string;
  client: ImapClient;
  folders: Folders;
  rows: Row[];
  change: LabelChange;
  wholeThread: boolean;
};

const trashedKey = (accountId: string) => `imapTrashedFrom:${accountId}`;

const origins = S.Record(recordKey, S.String);
const decodeOrigins = S.decodeUnknownEffect(S.fromJsonString(origins));

const trashedFrom = Effect.fnUntraced(function* (accountId: string) {
  return yield* decodeOrigins((yield* store.getKv(trashedKey(accountId))) ?? "{}");
});

export const editTrashedFrom = Effect.fnUntraced(function* (
  accountId: string,
  edit: (origins: Record<string, string>) => void,
) {
  const trashed = yield* trashedFrom(accountId);
  const before = JSON.stringify(trashed);
  yield* evaluate(() => edit(trashed));
  const after = JSON.stringify(trashed);
  if (after !== before) yield* store.setKv(trashedKey(accountId), after);
}, undisturbed);

export const forgetTrashedFrom = Effect.fnUntraced(function* (accountId: string) {
  return yield* store.setKv(trashedKey(accountId), "{}");
}, undisturbed);

type Moves = Map<string, Folder>;

const FOLDERS_MADE_WHEN_MISSING = new Map<string, [role: Exclude<Role, "INBOX">, name: string]>([
  ["TRASH", ["TRASH", "Trash"]],
  ["SPAM", ["SPAM", "Junk"]],
  [ARCHIVE_LABEL_ID, ["ARCHIVE", "Archive"]],
]);
const LEFT_IN_PLACE_BY_THREAD_MOVES = new Set<Role>(["SENT", "DRAFT", "TRASH", "SPAM"]);
const PUT_BACK_WHEN_REMOVED: Role[] = ["SPAM", "TRASH", "ARCHIVE"];

const pathOf = (row: Row) => parseMessageId(row.id).path;
const folderOf = (folders: Folders, row: Row) => folders.get(pathOf(row));
const roleOf = (folders: Folders, row: Row) => folderOf(folders, row)?.role ?? null;
const isUserFolder = (folders: Folders, label: string) => folders.get(label)?.role === null;
const isFolderLabel = (folders: Folders, label: string) =>
  label === "INBOX" || FOLDERS_MADE_WHEN_MISSING.has(label) || isUserFolder(folders, label);

const moveAll = (rows: Row[], destination: Folder): Moves =>
  new Map(rows.map((row) => [row.id, destination]));

function rowsShownIn(folders: Folders, rows: Row[], labels: string[]): Row[] {
  return rows.filter((row) => {
    const label = folderOf(folders, row)?.labelId;
    return !!label && labels.includes(label);
  });
}

function threadRowsToFile(
  { folders, change }: MoveRequest,
  elsewhere: Row[],
  target: string,
): Row[] {
  const removed = change.removeLabelIds ?? [];
  const staysPut = (role: Role | null) =>
    target !== "TRASH" &&
    role !== null &&
    LEFT_IN_PLACE_BY_THREAD_MOVES.has(role) &&
    !removed.includes(role);
  const received = elsewhere.filter((row) => !staysPut(roleOf(folders, row)));
  const movable =
    received.length > 0 ? received : elsewhere.filter((row) => roleOf(folders, row) !== "DRAFT");

  const changesJunk = target === "SPAM" || removed.includes("SPAM");
  if (!changesJunk) return movable;
  const shown = rowsShownIn(folders, movable, removed);
  return shown.length > 0 ? shown : movable.slice(-1);
}

const fileInto = Effect.fnUntraced(function* (
  request: MoveRequest,
  target: string,
): Effect.fn.Return<Moves, Error> {
  const { accountId, client, folders, rows, wholeThread } = request;
  const madeWhenMissing = FOLDERS_MADE_WHEN_MISSING.get(target);
  const destination = madeWhenMissing
    ? yield* ensureFolder(accountId, client, ...madeWhenMissing)
    : folders.forLabel(target);
  if (!destination) return new Map();
  const elsewhere = yield* evaluate(() => rows.filter((row) => pathOf(row) !== destination.path));
  return moveAll(
    wholeThread ? threadRowsToFile(request, elsewhere, target) : elsewhere,
    destination,
  );
});

const putBack = Effect.fnUntraced(function* (request: MoveRequest, roles: Role[]) {
  const { accountId, folders, rows } = request;
  const account = yield* getAccount(accountId);
  const trashed = yield* trashedFrom(accountId);
  const home = Effect.fnUntraced(function* (row: Row, role: Role) {
    const origin = role === "TRASH" ? folders.get(trashed[row.id] ?? "") : undefined;
    if (origin) return origin;
    const sender = yield* store.getMessageSender(accountId, row.id);
    const own = account && ownAddress(account, sender);
    return (own ? folders.withRole("SENT") : undefined) ?? folders.withRole("INBOX");
  });
  const moves: Moves = new Map();
  for (const row of rows) {
    const role = yield* evaluate(() => roleOf(folders, row));
    if (!role || !roles.includes(role)) continue;
    const destination = yield* home(row, role);
    if (destination) moves.set(row.id, destination);
  }
  return moves;
});

export const planMoves = Effect.fnUntraced(function* (
  request: MoveRequest,
): Effect.fn.Return<Moves, Error> {
  const { accountId, client, folders, rows, change } = request;
  const target = change.addLabelIds?.find((label) => isFolderLabel(folders, label));
  if (target) return yield* fileInto(request, target);

  const removed = change.removeLabelIds ?? [];
  const archived = removed.filter((label) => label === "INBOX" || isUserFolder(folders, label));
  if (archived.length > 0) {
    const archive = yield* ensureFolder(accountId, client, "ARCHIVE", "Archive");
    return yield* evaluate(() => moveAll(rowsShownIn(folders, rows, archived), archive));
  }

  const left = PUT_BACK_WHEN_REMOVED.filter((role) => removed.includes(role));
  return left.length > 0 ? yield* putBack(request, left) : new Map();
});
