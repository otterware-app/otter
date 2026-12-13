import { type ApiSuccess, type DriveStorage } from "@otter/contracts/drive";
import type { ApiKey, DriveMember, StorageChange } from "../shared/operations.ts";
import { signedIn, API } from "./account.ts";
import { request } from "./transport.ts";
import { forget } from "./cache.ts";
import { ref } from "./documents.ts";

// Drives and your account, for Settings: making a shared drive, its members
// and owner, where it stores files, and your API keys. These manage a drive
// rather than reach its documents, so a drive that's off here is managed too.

export async function createDrive(name: string): Promise<{ id: string }> {
  const auth = await signedIn();
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error("Give it a name.");
  const result = await request<ApiSuccess<{ id: string }>>(
    `${API}/folders`,
    { method: "POST", body: JSON.stringify({ name: clean, kind: "shared" }) },
    auth,
  );
  forget();
  return { id: result.data.id };
}

export async function renameDrive(id: string, name: string): Promise<void> {
  const auth = await signedIn();
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error("Give it a name.");
  await request(
    `${API}/folders/${ref(id)}`,
    { method: "PATCH", body: JSON.stringify({ name: clean }) },
    auth,
  );
  forget();
}

export async function deleteDrive(id: string): Promise<void> {
  const auth = await signedIn();
  await request(`${API}/folders/${ref(id)}`, { method: "DELETE" }, auth);
  forget();
}

export async function driveMembers(id: string): Promise<DriveMember[]> {
  const auth = await signedIn();
  return (await request<ApiSuccess<DriveMember[]>>(`${API}/folders/${ref(id)}/members`, {}, auth))
    .data;
}

/** Gives a shared drive to one of its members; you stay on as an editor. */
export async function transferDrive(id: string, userId: string): Promise<void> {
  const auth = await signedIn();
  await request(
    `${API}/folders/${ref(id)}/owner`,
    { method: "POST", body: JSON.stringify({ userId }) },
    auth,
  );
  forget();
}

export async function storage(id: string): Promise<DriveStorage> {
  const auth = await signedIn();
  return (await request<ApiSuccess<DriveStorage>>(`${API}/folders/${ref(id)}/storage`, {}, auth))
    .data;
}

/**
 * Changes a drive's storage: `connect` a bucket (Drive checks it first),
 * choose the one for new uploads (`default`, null for Otterware's), replace a
 * bucket's keys (`keys`), `verify` it, or `disconnect` it.
 */
export async function changeStorage(id: string, change: StorageChange): Promise<unknown> {
  const auth = await signedIn();
  const base = `${API}/folders/${ref(id)}/storage`;
  switch (change.action) {
    case "connect":
      return (
        await request<ApiSuccess<unknown>>(
          base,
          { method: "POST", body: JSON.stringify(change.input) },
          auth,
        )
      ).data;
    case "default":
      return request(
        base,
        { method: "PATCH", body: JSON.stringify({ defaultBackendId: change.backendId }) },
        auth,
      );
    case "keys":
      return request(
        `${base}/${ref(change.backendId)}`,
        { method: "PATCH", body: JSON.stringify(change.keys) },
        auth,
      );
    case "verify":
      return request(`${base}/${ref(change.backendId)}/verify`, { method: "POST" }, auth);
    case "disconnect":
      return request(`${base}/${ref(change.backendId)}`, { method: "DELETE" }, auth);
  }
}

export async function apiKeys(): Promise<ApiKey[]> {
  const auth = await signedIn();
  const result = await request<{ apiKeys?: ApiKey[] } | ApiKey[]>(
    "/api/auth/api-key/list?configId=user",
    {},
    auth,
  );
  const list = Array.isArray(result) ? result : (result.apiKeys ?? []);
  return list.map(({ id, name, start, createdAt }) => ({
    id,
    name,
    start,
    createdAt: String(createdAt),
  }));
}

/** A new key: its secret is answered once, here, and never again. */
export async function createApiKey(name: string): Promise<{ key: string }> {
  const auth = await signedIn();
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error("Give it a name.");
  const result = await request<{ key: string }>(
    "/api/auth/api-key/create",
    { method: "POST", body: JSON.stringify({ configId: "user", name: clean, prefix: "otw_" }) },
    auth,
  );
  return { key: result.key };
}

export async function revokeApiKey(keyId: string): Promise<void> {
  const auth = await signedIn();
  await request(
    "/api/auth/api-key/delete",
    { method: "POST", body: JSON.stringify({ configId: "user", keyId }) },
    auth,
  );
}
