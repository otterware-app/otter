import * as Effect from "effect/Effect";
import * as answers from "./answers.ts";
import { documentAccess } from "./access.ts";
import { ask, request } from "./transport.ts";
import { API } from "./account.ts";
import { ref, artifact } from "./documents.ts";
import { forget } from "./cache.ts";
import { reachable } from "./folders.ts";

export const rename = Effect.fnUntraced(function* (
  id: string,
  folderId: string | undefined,
  title: string,
) {
  const clean = title.trim().slice(0, 200);
  if (!clean) return yield* Effect.fail(new Error("Give it a title."));
  const { auth, folder } = yield* documentAccess(id, folderId);
  const { data } = yield* ask(answers.readArtifact, `${API}/artifacts/${ref(id)}`, {
    init: { method: "PATCH", body: JSON.stringify({ title: clean }) },
    auth,
    folder,
  });
  // After the change, so a lookup made meanwhile isn't kept.
  forget(id);
  return artifact(data);
});

export const setArchived = Effect.fnUntraced(function* (
  id: string,
  folderId: string | undefined,
  archived: boolean,
) {
  const { auth, folder } = yield* documentAccess(id, folderId);
  yield* request(`${API}/artifacts/${ref(id)}${archived ? "" : "/restore"}`, {
    init: { method: archived ? "DELETE" : "POST" },
    auth,
    folder,
  });
  forget(id);
});

export const promoteVersion = Effect.fnUntraced(function* (
  id: string,
  folderId: string | undefined,
  versionNumber: number,
) {
  const { auth, folder } = yield* documentAccess(id, folderId);
  const { data } = yield* ask(answers.readArtifact, `${API}/artifacts/${ref(id)}/promote`, {
    init: { method: "POST", body: JSON.stringify({ version: versionNumber }) },
    auth,
    folder,
  });
  forget(id);
  return artifact(data);
});

export const move = Effect.fnUntraced(function* (
  id: string,
  folderId: string | undefined,
  destination: string,
) {
  const { auth, folder } = yield* documentAccess(id, folderId);
  yield* reachable(destination);
  const { data } = yield* ask(answers.readArtifact, `${API}/artifacts/${ref(id)}/move`, {
    init: { method: "POST", body: JSON.stringify({ folderId: destination }) },
    auth,
    folder,
  });
  forget(id);
  return artifact(data);
});

export const deletePermanently = Effect.fnUntraced(function* (
  id: string,
  folderId: string | undefined,
) {
  const { auth, folder } = yield* documentAccess(id, folderId);
  yield* request(`${API}/artifacts/${ref(id)}/permanent`, {
    init: { method: "DELETE" },
    auth,
    folder,
  });
  forget(id);
});

export const createFolder = Effect.fnUntraced(function* (parentId: string, name: string) {
  const auth = yield* reachable(parentId);
  const clean = name.trim().slice(0, 80);
  if (!clean) return yield* Effect.fail(new Error("Give it a name."));
  const { data } = yield* ask(answers.readMade, `${API}/folders`, {
    init: { method: "POST", body: JSON.stringify({ name: clean, parentId, kind: "folder" }) },
    auth,
  });
  forget();
  return data;
});

export const updateFolder = Effect.fnUntraced(function* (
  id: string,
  change: { name?: string; parentId?: string },
) {
  const auth = yield* reachable(id);
  if (change.parentId) yield* reachable(change.parentId);
  const name = change.name?.trim().slice(0, 80);
  if (change.name !== undefined && !name) return yield* Effect.fail(new Error("Give it a name."));
  yield* request(`${API}/folders/${ref(id)}`, {
    init: {
      method: "PATCH",
      body: JSON.stringify({
        ...(name ? { name } : {}),
        ...(change.parentId ? { parentId: change.parentId } : {}),
      }),
    },
    auth,
  });
  forget();
});

export const deleteFolder = Effect.fnUntraced(function* (id: string) {
  const auth = yield* reachable(id);
  yield* request(`${API}/folders/${ref(id)}`, { init: { method: "DELETE" }, auth });
  forget();
});
