import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
/**
 * What this device keeps of Accounting: the lists last seen, shown at once and when Accounting
 * can't be reached, and the entries made then, waiting to be sent. All of it is filed under the
 * Otter account, so another account's never shows.
 */

import type { CreateEntry } from "@otter/contracts/accounting";
import {
  attempt,
  backendCache,
  getOtterUser,
  localState,
  platform,
  readJson,
  runCommit,
  sha256Hex,
} from "@otter/core/extension-kit";

const LISTS = "otter-accounting/lists";
const OUTBOX = "otter-accounting/outbox.json";
const MAX_LISTS = 300;

/** Raised when what a list holds changes shape: a copy kept before isn't shown as if it were whole. */
const SHAPE = 3;

const listPath = async (user: string, key: string) =>
  `${LISTS}/${await sha256Hex(`${SHAPE}\n${user}\n${key}`)}.json`;

const cache = backendCache(() => ({ files: platform().files, lock: Semaphore.makeUnsafe(1) }));

export async function savedList<T>(
  user: string,
  key: string,
): Promise<{ at: number; data: T } | null> {
  const owner = cache();
  const path = await listPath(user, key);
  if (owner !== cache() || getOtterUser()?.id !== user) return null;
  return readJson(path);
}

// Finish accepted writes before clearing the old account's lists.
function updateLists(item?: { user: string; key: string; data: unknown }) {
  const host = cache();
  return runCommit(
    Semaphore.withPermit(
      host.lock,
      attempt(async () => {
        if (host !== cache()) return;
        if (item) {
          const { user } = item;
          const path = await listPath(user, item.key);
          if (host !== cache() || getOtterUser()?.id !== user) return;
          await host.files.write(path, JSON.stringify({ at: Date.now(), data: item.data }));
        }
        const files = await host.files.list(LISTS);
        const keep = item ? MAX_LISTS : 0;
        if (files.length <= keep) return;
        if (keep) files.sort((a, b) => a.modifiedAt - b.modifiedAt);
        for (const file of files.slice(0, files.length - keep))
          await host.files.remove(`${LISTS}/${file.name}`).catch(() => {});
      }),
    ),
  ).catch(() => {});
}

export function saveList(user: string, key: string, data: unknown): void {
  void updateLists({ user, key, data });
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

const outbox = localState<Waiting[]>(OUTBOX, (saved) => saved ?? []);

export const waiting = (user: string) =>
  Effect.map(outbox.read, (list) => list.filter((w) => w.user === user));

export const keepWaiting = (item: Waiting) =>
  outbox.modify((list) => [
    undefined,
    [...list.filter((w) => w.user !== item.user || w.input.key !== item.input.key), item],
  ]);

export const stopWaiting = (user: string, key: string) =>
  outbox.modify((list) => [undefined, list.filter((w) => w.user !== user || w.input.key !== key)]);
