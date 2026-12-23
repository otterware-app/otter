import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { driveStorageResponseSchema, storageBackendResponseSchema } from "@otter/contracts/drive";
import type { StorageChange } from "../shared/operations.ts";
import * as answers from "./answers.ts";
import { signedIn, API } from "./account.ts";
import { ask, request } from "./transport.ts";
import { forget } from "./cache.ts";
import { ref } from "./documents.ts";

// Drives and your account, for Settings: making a shared drive, its members
// and owner, where it stores files, and your API keys. These manage a drive
// rather than reach its documents, so a drive that's off here is managed too.
const readStorage = S.decodeUnknownEffect(driveStorageResponseSchema);
const readBackend = S.decodeUnknownEffect(storageBackendResponseSchema);
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const patch = (body: unknown): RequestInit => ({ method: "PATCH", body: JSON.stringify(body) });

const named = (name: string) => {
  const clean = name.trim().slice(0, 80);
  return clean ? Effect.succeed(clean) : Effect.fail(new Error("Give it a name."));
};

export const createDrive = Effect.fnUntraced(function* (name: string) {
  const auth = yield* signedIn;
  const init = post({ name: yield* named(name), kind: "shared" });
  const { data } = yield* ask(answers.readMade, `${API}/folders`, { init, auth });
  forget();
  return data;
});

export const renameDrive = Effect.fnUntraced(function* (id: string, name: string) {
  const auth = yield* signedIn;
  const init = patch({ name: yield* named(name) });
  yield* request(`${API}/folders/${ref(id)}`, { init, auth });
  forget();
});

export const deleteDrive = Effect.fnUntraced(function* (id: string) {
  const auth = yield* signedIn;
  yield* request(`${API}/folders/${ref(id)}`, { init: { method: "DELETE" }, auth });
  forget();
});

export const driveMembers = Effect.fnUntraced(function* (id: string) {
  const auth = yield* signedIn;
  return (yield* ask(answers.readMembers, `${API}/folders/${ref(id)}/members`, { auth })).data;
});

/** Gives a shared drive to one of its members; you stay on as an editor. */
export const transferDrive = Effect.fnUntraced(function* (id: string, userId: string) {
  const auth = yield* signedIn;
  yield* request(`${API}/folders/${ref(id)}/owner`, { init: post({ userId }), auth });
  forget();
});

export const storage = Effect.fnUntraced(function* (id: string) {
  const auth = yield* signedIn;
  return (yield* ask(readStorage, `${API}/folders/${ref(id)}/storage`, { auth })).data;
});

/**
 * Changes a drive's storage: `connect` a bucket (Drive checks it first),
 * choose the one for new uploads (`default`, null for Otterware's), replace a
 * bucket's keys (`keys`), `verify` it, or `disconnect` it.
 */
export const changeStorage = Effect.fnUntraced(function* (id: string, change: StorageChange) {
  const auth = yield* signedIn;
  const base = `${API}/folders/${ref(id)}/storage`;
  const send = (path: string, init: RequestInit) =>
    Effect.as(request(path, { init, auth }), undefined);
  switch (change.action) {
    case "connect":
      return (yield* ask(readBackend, base, { init: post(change.input), auth })).data;
    case "default":
      return yield* send(base, patch({ defaultBackendId: change.backendId }));
    case "keys":
      return yield* send(`${base}/${ref(change.backendId)}`, patch(change.keys));
    case "verify":
      return yield* send(`${base}/${ref(change.backendId)}/verify`, { method: "POST" });
    case "disconnect":
      return yield* send(`${base}/${ref(change.backendId)}`, { method: "DELETE" });
  }
});

export const apiKeys = Effect.fnUntraced(function* () {
  const auth = yield* signedIn;
  const answer = yield* ask(answers.readApiKeys, "/api/auth/api-key/list?configId=user", { auth });
  const list = Array.isArray(answer) ? answer : (answer.apiKeys ?? []);
  return list.map(({ id, name, start, createdAt }) => ({
    id,
    name: name ?? null,
    start: start ?? null,
    createdAt: String(createdAt),
  }));
});

/** A new key: its secret is answered once, here, and never again. */
export const createApiKey = Effect.fnUntraced(function* (name: string) {
  const auth = yield* signedIn;
  const init = post({ configId: "user", name: yield* named(name), prefix: "otw_" });
  return yield* ask(answers.readMadeKey, "/api/auth/api-key/create", { init, auth });
});

export const revokeApiKey = Effect.fnUntraced(function* (keyId: string) {
  const auth = yield* signedIn;
  const init = post({ configId: "user", keyId });
  yield* request("/api/auth/api-key/delete", { init, auth });
});
