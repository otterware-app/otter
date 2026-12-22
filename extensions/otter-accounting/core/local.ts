import { z } from "zod";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
/**
 * What this device keeps of Accounting: the lists last seen, shown at once and when Accounting
 * can't be reached, and the entries made then, waiting to be sent. All of it is filed under the
 * Otter account, so another account's never shows.
 */

import { createEntrySchema, type CreateEntry } from "@otter/contracts/accounting";
import {
  attempt,
  backendCache,
  getOtterUser,
  localState,
  platform,
  readJson,
  commit,
  sha256Hex,
} from "@otter/core/extension-kit";

const LISTS = "otter-accounting/lists";
const OUTBOX = "otter-accounting/outbox.json";
const MAX_LISTS = 300;

/** Raised when what a list holds changes shape: a copy kept before isn't shown as if it were whole. */
const SHAPE = 3;

const listPath = (user: string, key: string) =>
  attempt(() => sha256Hex(`${SHAPE}\n${user}\n${key}`)).pipe(
    Effect.map((hash) => `${LISTS}/${hash}.json`),
  );

const cache = backendCache(() => ({ files: platform().files, lock: Semaphore.makeUnsafe(1) }));

export const savedList = Effect.fnUntraced(function* (user: string, key: string) {
  const owner = cache();
  const path = yield* listPath(user, key);
  if (owner !== cache() || getOtterUser()?.id !== user) return null;
  return yield* attempt(() => readJson<unknown>(path));
});

// Finish accepted writes before clearing the old account's lists.
function updateLists(item?: { user: string; key: string; data: unknown }) {
  const host = cache();
  return commit(
    Semaphore.withPermit(
      host.lock,
      Effect.gen(function* () {
        if (host !== cache()) return;
        if (item) {
          const { user } = item;
          const path = yield* listPath(user, item.key);
          if (host !== cache() || getOtterUser()?.id !== user) return;
          yield* attempt(() =>
            host.files.write(path, JSON.stringify({ at: Date.now(), data: item.data })),
          );
        }
        const files = yield* attempt(() => host.files.list(LISTS));
        const keep = item ? MAX_LISTS : 0;
        if (files.length <= keep) return;
        if (keep) files.sort((a, b) => a.modifiedAt - b.modifiedAt);
        for (const file of files.slice(0, files.length - keep))
          yield* attempt(() => host.files.remove(`${LISTS}/${file.name}`)).pipe(Effect.ignore);
      }),
    ),
  ).pipe(Effect.ignore);
}

export function saveList(user: string, key: string, data: unknown) {
  return updateLists({ user, key, data }).pipe(
    Effect.forkDetach({ startImmediately: true }),
    Effect.asVoid,
  );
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

export const entryInput = createEntrySchema.loose().extend({
  description: z.string(),
  key: z.string().min(1).max(64),
  counterparty: z.string().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  note: z.string().optional(),
});
const pending = z.looseObject({
  user: z.string(),
  workspace: z.string(),
  input: entryInput,
  at: z.number(),
  error: z.string().optional(),
});
const outbox = localState<unknown[]>(OUTBOX, (saved) => z.array(z.unknown()).parse(saved ?? []));

export const waiting = (user: string) =>
  Effect.map(outbox.read, (list) =>
    list.flatMap((value) => {
      const item = pending.safeParse(value).data;
      return item?.user === user ? [item] : [];
    }),
  );

// Keep unreadable entries for the version that understands them.
function without(list: unknown[], user: string, key: string) {
  return list.filter((value) => {
    const item = pending.safeParse(value).data;
    return item?.user !== user || item.input.key !== key;
  });
}

export const keepWaiting = (item: Waiting) =>
  outbox.modify((list) => [undefined, [...without(list, item.user, item.input.key), item]]);

export const stopWaiting = (user: string, key: string) =>
  outbox.modify((list) => [undefined, without(list, user, key)]);
