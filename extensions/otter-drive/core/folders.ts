import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { attempt, platform } from "@otter/core/extension-kit";
import { type ApiSuccess, type Folder } from "@otter/contracts/drive";
import type { DriveFolder } from "../shared/operations.ts";
import * as local from "./local.ts";
import { assertCurrent, type Session, API, signedIn, HIDDEN, SHARED } from "./account.ts";
import { requestList } from "./transport.ts";

export async function allFolders(auth: Session): Promise<DriveFolder[]> {
  const folders = auth.cache.folders.get(
    "folders",
    attempt(async () => {
      const result = await requestList<ApiSuccess<Folder[]>>(`${API}/folders`, auth);
      const list = result.data.map(({ id, name, slug, parentId, kind, role, shared }) => ({
        id,
        name,
        slug,
        parentId,
        kind,
        role,
        shared: shared === true,
      }));
      assertCurrent(auth);
      local.saveList(auth.user, "folders", list);
      return list;
    }),
  );
  return Effect.runPromise(folders);
}

export function driveOf(list: DriveFolder[], folder: DriveFolder): DriveFolder {
  const byId = new Map(list.map((f) => [f.id, f]));
  let current = folder;
  for (let i = 0; current.parentId && byId.has(current.parentId) && i < 50; i++)
    current = byId.get(current.parentId)!;
  return current;
}

export async function drives(): Promise<DriveFolder[]> {
  const list = await allFolders(await signedIn());
  return list.filter((f) => driveOf(list, f).id === f.id);
}

export async function folders(): Promise<DriveFolder[]> {
  const auth = await signedIn();
  const hidden = new Set(auth.hidden ?? []);
  const list = await allFolders(auth);
  return list.filter((f) => !hidden.has(driveOf(list, f).id));
}

const hiddenWrites = Semaphore.makeUnsafe(1);

export function setDriveHidden(id: string, hidden: boolean): Promise<void> {
  return Effect.runPromise(
    Semaphore.withPermit(
      hiddenWrites,
      Effect.gen(function* () {
        const auth = yield* attempt(() => signedIn());
        const next = new Set(auth.hidden);
        if (hidden) next.add(id);
        else next.delete(id);
        yield* attempt(() => platform().secrets.set(HIDDEN, JSON.stringify([...next])));
      }),
    ),
  );
}

/**
 * The session, when the folder (or, with none, Shared with me) is in a drive
 * that's on; refused otherwise, so nothing here reaches a drive you turned off.
 */
export async function reachable(folderId: string | undefined): Promise<Session> {
  const auth = await signedIn();
  const refused = refusal(folderId ? await allFolders(auth) : [], auth, folderId);
  if (refused) throw new Error(refused);
  return auth;
}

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
