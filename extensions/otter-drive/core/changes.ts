import { type ApiSuccess, type Artifact } from "@otter/contracts/drive";
import type { DriveArtifact } from "../shared/operations.ts";
import { documentAccess } from "./access.ts";
import { request } from "./transport.ts";
import { API } from "./account.ts";
import { ref, artifact } from "./documents.ts";
import { forget } from "./cache.ts";
import { reachable } from "./folders.ts";

export async function rename(
  id: string,
  folderId: string | undefined,
  title: string,
): Promise<DriveArtifact> {
  const clean = title.trim().slice(0, 200);
  if (!clean) throw new Error("Give it a title.");
  const { auth, folder } = await documentAccess(id, folderId);
  const result = await request<ApiSuccess<Artifact>>(
    `${API}/artifacts/${ref(id)}`,
    { method: "PATCH", body: JSON.stringify({ title: clean }) },
    auth,
    folder,
  );
  // After the change, so a lookup made meanwhile isn't kept.
  forget(id);
  return artifact(result.data);
}

export async function setArchived(
  id: string,
  folderId: string | undefined,
  archived: boolean,
): Promise<void> {
  const { auth, folder } = await documentAccess(id, folderId);
  await request(
    `${API}/artifacts/${ref(id)}${archived ? "" : "/restore"}`,
    { method: archived ? "DELETE" : "POST" },
    auth,
    folder,
  );
  forget(id);
}

export async function promoteVersion(
  id: string,
  folderId: string | undefined,
  versionNumber: number,
): Promise<DriveArtifact> {
  const { auth, folder } = await documentAccess(id, folderId);
  const result = await request<ApiSuccess<Artifact>>(
    `${API}/artifacts/${ref(id)}/promote`,
    { method: "POST", body: JSON.stringify({ version: versionNumber }) },
    auth,
    folder,
  );
  forget(id);
  return artifact(result.data);
}

export async function move(
  id: string,
  folderId: string | undefined,
  destination: string,
): Promise<DriveArtifact> {
  const { auth, folder } = await documentAccess(id, folderId);
  await reachable(destination);
  const result = await request<ApiSuccess<Artifact>>(
    `${API}/artifacts/${ref(id)}/move`,
    { method: "POST", body: JSON.stringify({ folderId: destination }) },
    auth,
    folder,
  );
  forget(id);
  return artifact(result.data);
}

export async function deletePermanently(id: string, folderId: string | undefined): Promise<void> {
  const { auth, folder } = await documentAccess(id, folderId);
  await request(`${API}/artifacts/${ref(id)}/permanent`, { method: "DELETE" }, auth, folder);
  forget(id);
}

export async function createFolder(parentId: string, name: string): Promise<{ id: string }> {
  const auth = await reachable(parentId);
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error("Give it a name.");
  const result = await request<ApiSuccess<{ id: string }>>(
    `${API}/folders`,
    { method: "POST", body: JSON.stringify({ name: clean, parentId, kind: "folder" }) },
    auth,
  );
  forget();
  return { id: result.data.id };
}

export async function updateFolder(
  id: string,
  change: { name?: string; parentId?: string },
): Promise<void> {
  const auth = await reachable(id);
  if (change.parentId) await reachable(change.parentId);
  const name = change.name?.trim().slice(0, 80);
  if (change.name !== undefined && !name) throw new Error("Give it a name.");
  await request(
    `${API}/folders/${ref(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify({
        ...(name ? { name } : {}),
        ...(change.parentId ? { parentId: change.parentId } : {}),
      }),
    },
    auth,
  );
  forget();
}

export async function deleteFolder(id: string): Promise<void> {
  const auth = await reachable(id);
  await request(`${API}/folders/${ref(id)}`, { method: "DELETE" }, auth);
  forget();
}
