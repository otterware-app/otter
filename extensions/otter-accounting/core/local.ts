import * as Clock from "effect/Clock";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
/**
 * What this device keeps of Accounting: the lists last seen, shown at once and when Accounting
 * can't be reached, and the entries made then, waiting to be sent. All of it is filed under the
 * Otter account, so another account's never shows.
 */

import { createEntrySchema, type CreateEntry } from "@otter/contracts/accounting";
import {
  Files,
  backendState,
  getOtterUser,
  localState,
  readJson,
  commit,
  commitLater,
  sha256Hex,
} from "@otter/core/extension-kit";

const LISTS = "otter-accounting/lists";
const OUTBOX = "otter-accounting/outbox.json";
const MAX_LISTS = 300;

/** Raised when what a list holds changes shape: a copy kept before isn't shown as if it were whole. */
const SHAPE = 3;

const listPath = (user: string, key: string) =>
  sha256Hex(`${SHAPE}\n${user}\n${key}`).pipe(Effect.map((hash) => `${LISTS}/${hash}.json`));

const cache = backendState(() => Semaphore.makeUnsafe(1));

export const savedList = Effect.fnUntraced(function* (user: string, key: string) {
  const owner = yield* cache;
  const path = yield* listPath(user, key);
  if (owner !== (yield* cache) || getOtterUser()?.id !== user) return null;
  return yield* readJson<unknown>(path);
});

// Finish accepted writes before clearing the old account's lists.
const updateLists = Effect.fnUntraced(function* (item?: {
  user: string;
  key: string;
  data: unknown;
}) {
  const host = yield* cache;
  const write = Semaphore.withPermit(
    host,
    Effect.gen(function* () {
      if (host !== (yield* cache)) return;
      const storage = yield* Files;
      if (item) {
        const { user } = item;
        const path = yield* listPath(user, item.key);
        if (host !== (yield* cache) || getOtterUser()?.id !== user) return;
        const at = yield* Clock.currentTimeMillis;
        yield* storage.write(path, JSON.stringify({ at, data: item.data }));
      }
      const files = yield* storage.list(LISTS);
      const keep = item ? MAX_LISTS : 0;
      if (files.length <= keep) return;
      if (keep) files.sort((a, b) => a.modifiedAt - b.modifiedAt);
      for (const file of files.slice(0, files.length - keep))
        yield* Effect.ignore(storage.remove(`${LISTS}/${file.name}`));
    }),
  );
  if (item) return yield* commitLater(Effect.ignore(write));
  yield* Effect.ignore(commit(write));
});

export function saveList(user: string, key: string, data: unknown) {
  return updateLists({ user, key, data });
}

export const forgetLists = () => updateLists();

/** An entry made while Accounting couldn't be reached. `error`: Accounting refused it since. */
export type Waiting = {
  user: string;
  workspace: string;
  input: CreateEntry;
  at: number;
  error?: string;
};

export const entryInput = S.StructWithRest(
  S.Struct({
    ...createEntrySchema.fields,
    description: S.String,
    key: S.String.check(S.isMinLength(1)).check(S.isMaxLength(64)),
    counterparty: S.optional(S.NullOr(S.String)),
    categoryId: S.optional(S.NullOr(S.String)),
    note: S.optional(S.String),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const pending = S.StructWithRest(
  S.Struct({
    user: S.String,
    workspace: S.String,
    input: entryInput,
    at: S.Finite,
    error: S.optional(S.String),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const readPending = S.decodeUnknownOption(pending);
const readOutbox = S.decodeUnknownSync(S.mutable(S.Array(S.Unknown)));
const outbox = localState<unknown[]>(OUTBOX, (saved) => readOutbox(saved ?? []));

export const waiting = (user: string) =>
  Effect.map(outbox.read, (list) =>
    list.flatMap((value) => {
      const item = Option.getOrUndefined(readPending(value));
      return item?.user === user ? [item] : [];
    }),
  );

// Keep unreadable entries for the version that understands them.
function without(list: unknown[], user: string, key: string) {
  return list.filter((value) => {
    const item = Option.getOrUndefined(readPending(value));
    return item?.user !== user || item.input.key !== key;
  });
}

export const keepWaiting = (item: Waiting) =>
  outbox.modify((list) => [undefined, [...without(list, item.user, item.input.key), item]]);

export const stopWaiting = (user: string, key: string) =>
  outbox.modify((list) => [undefined, without(list, user, key)]);
