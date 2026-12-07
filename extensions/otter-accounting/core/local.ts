/**
 * What this device keeps of Accounting: the lists last seen, shown at once and when Accounting
 * can't be reached, and the entries made then, waiting to be sent. All of it is filed under the
 * Otter account, so another account's never shows.
 */

import type { CreateEntry } from "@otter/contracts/accounting";
import { platform, readJson, sha256Hex, writeJson } from "@otter/core/extension-kit";

const LISTS = "otter-accounting/lists";
const OUTBOX = "otter-accounting/outbox.json";
const MAX_LISTS = 300;

/** Raised when what a list holds changes shape: a copy kept before isn't shown as if it were whole. */
const SHAPE = 3;

const listPath = async (user: string, key: string) =>
  `${LISTS}/${await sha256Hex(`${SHAPE}\n${user}\n${key}`)}.json`;

export async function savedList<T>(
  user: string,
  key: string,
): Promise<{ at: number; data: T } | null> {
  return readJson(await listPath(user, key));
}

export function saveList(user: string, key: string, data: unknown): void {
  void (async () => {
    await platform().files.write(
      await listPath(user, key),
      JSON.stringify({ at: Date.now(), data }),
    );
    const files = await platform().files.list(LISTS);
    if (files.length <= MAX_LISTS) return;
    files.sort((a, b) => a.modifiedAt - b.modifiedAt);
    for (const f of files.slice(0, files.length - MAX_LISTS))
      await platform()
        .files.remove(`${LISTS}/${f.name}`)
        .catch(() => {});
  })().catch(() => {});
}

export async function forgetLists(): Promise<void> {
  for (const f of await platform()
    .files.list(LISTS)
    .catch(() => []))
    await platform()
      .files.remove(`${LISTS}/${f.name}`)
      .catch(() => {});
}

/** An entry made while Accounting couldn't be reached. `error`: Accounting refused it since. */
export type Waiting = {
  user: string;
  workspace: string;
  input: CreateEntry;
  at: number;
  error?: string;
};

let outbox: Promise<Waiting[]> | null = null;
const load = () => (outbox ??= readJson<Waiting[]>(OUTBOX).then((list) => list ?? []));

export async function waiting(user: string): Promise<Waiting[]> {
  return (await load()).filter((w) => w.user === user);
}

async function setOutbox(change: (list: Waiting[]) => Waiting[]): Promise<void> {
  const next = change(await load());
  outbox = Promise.resolve(next);
  await writeJson(OUTBOX, next);
}

export const keepWaiting = (item: Waiting) =>
  setOutbox((list) => [...list.filter((w) => w.input.key !== item.input.key), item]);

export const stopWaiting = (key: string) =>
  setOutbox((list) => list.filter((w) => w.input.key !== key));
