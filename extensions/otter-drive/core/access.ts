import * as Effect from "effect/Effect";
import * as answers from "./answers.ts";
import { assertCurrent, signedIn, API } from "./account.ts";
import { ask } from "./transport.ts";
import { ref, artifact, version } from "./documents.ts";
import { allFolders, refusal } from "./folders.ts";

/**
 * A document, when its own folder is in a drive that's on. Drive finds a
 * document by id anywhere you can reach, so the folder the caller names is
 * only a hint: the check is on where the document is. Gives the folder to
 * name in later calls (none for a document shared with you on its own).
 */
export const documentAccess = Effect.fnUntraced(function* (id: string, hint: string | undefined) {
  const auth = yield* signedIn;
  const lookup = auth.cache.documents.get(
    id,
    Effect.map(
      ask(answers.readArtifact, `${API}/artifacts/${ref(id)}`, { auth, folder: hint }),
      ({ data }) => data,
    ),
  );
  const [raw, list] = yield* Effect.all([lookup, allFolders(auth)], { concurrency: 2 });
  yield* assertCurrent(auth);
  const home = raw.folderId || raw.organizationId;
  const refused = refusal(home ? list : [], auth, home);
  if (refused) return yield* Effect.fail(new Error(refused));
  return { auth, folder: list.some((f) => f.id === home) ? home : undefined, raw };
});

export const getArtifact = (id: string, folderId?: string) =>
  Effect.map(documentAccess(id, folderId), ({ raw }) => artifact(raw));

export const versions = Effect.fnUntraced(function* (id: string, folderId?: string) {
  const { auth, folder } = yield* documentAccess(id, folderId);
  const { data } = yield* ask(answers.readVersions, `${API}/artifacts/${ref(id)}/versions`, {
    auth,
    folder,
  });
  return data.map(version);
});
