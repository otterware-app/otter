import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { Secrets, backendState } from "@otter/core/extension-kit";
import type { DriveFolder } from "../shared/operations.ts";
import * as answers from "./answers.ts";
import * as local from "./local.ts";
import { assertCurrent, type Session, API, signedIn, HIDDEN, SHARED } from "./account.ts";
import { askList } from "./transport.ts";

export const allFolders = (auth: Session): Effect.Effect<DriveFolder[], Error> =>
  Effect.suspend(() =>
    auth.cache.folders.get(
      "folders",
      Effect.gen(function* () {
        const { data } = yield* askList(answers.readFolders, `${API}/folders`, auth);
        const list = data.map((folder) => ({ ...folder, shared: folder.shared === true }));
        yield* assertCurrent(auth);
        yield* local.saveList(auth.user, "folders", list);
        return list;
      }),
    ),
  );

export function driveOf(list: DriveFolder[], folder: DriveFolder): DriveFolder {
  const byId = new Map(list.map((f) => [f.id, f]));
  let current = folder;
  for (let i = 0; current.parentId && byId.has(current.parentId) && i < 50; i++)
    current = byId.get(current.parentId)!;
  return current;
}

export const drives = Effect.fnUntraced(function* () {
  const list = yield* allFolders(yield* signedIn);
  return list.filter((f) => driveOf(list, f).id === f.id);
});

export const folders = Effect.fnUntraced(function* () {
  const auth = yield* signedIn;
  const hidden = new Set(auth.hidden);
  const list = yield* allFolders(auth);
  return list.filter((f) => !hidden.has(driveOf(list, f).id));
});

const hiddenWrites = backendState(() => Semaphore.makeUnsafe(1));

export const setDriveHidden = Effect.fnUntraced(function* (id: string, hidden: boolean) {
  yield* Semaphore.withPermit(
    yield* hiddenWrites,
    Effect.gen(function* () {
      const auth = yield* signedIn;
      const next = new Set(auth.hidden);
      if (hidden) next.add(id);
      else next.delete(id);
      const secrets = yield* Secrets;
      yield* secrets.set(HIDDEN, JSON.stringify([...next]));
    }),
  );
});

/**
 * The session, when the folder (or, with none, Shared with me) is in a drive
 * that's on; refused otherwise, so nothing here reaches a drive you turned off.
 */
export const reachable = Effect.fnUntraced(function* (folderId: string | undefined) {
  const auth = yield* signedIn;
  const refused = refusal(folderId ? yield* allFolders(auth) : [], auth, folderId);
  if (refused) return yield* Effect.fail(new Error(refused));
  return auth;
});

export function refusal(
  list: DriveFolder[],
  auth: Pick<Session, "hidden">,
  folderId: string | undefined,
): string | null {
  const hidden = new Set(auth.hidden ?? []);
  const folder = folderId ? list.find((f) => f.id === folderId) : undefined;
  if (folder)
    return hidden.has(driveOf(list, folder).id) ? "That drive is turned off in Otter." : null;
  return hidden.has(SHARED) ? "Shared with me is turned off in Otter." : null;
}
