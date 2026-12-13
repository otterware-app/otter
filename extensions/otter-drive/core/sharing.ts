import {
  type ApiSuccess,
  type Person,
  type ShareRole,
  type Sharing,
  type SharingResponse,
} from "@otter/contracts/drive";
import type { ShareTarget } from "../shared/operations.ts";
import { signedIn, API } from "./account.ts";
import { allFolders, reachable } from "./folders.ts";
import { request } from "./transport.ts";
import { ref } from "./documents.ts";
import { documentAccess } from "./access.ts";
import { forget } from "./cache.ts";

async function sharingCall<T>(
  target: ShareTarget,
  rest: string,
  init: RequestInit = {},
): Promise<T> {
  if (target.type === "folder") {
    // A shared drive's members are managed from Settings, on or off here; its
    // folders, like its documents, only when it's on.
    const auth = await signedIn();
    const list = await allFolders(auth);
    const drive = list.find((f) => f.id === target.id && f.kind === "shared" && !f.parentId);
    if (!drive) await reachable(target.id);
    return request<T>(`${API}/folders/${ref(target.id)}/sharing${rest}`, init, auth);
  }
  const { auth, folder } = await documentAccess(target.id, target.folderId);
  return request<T>(`${API}/artifacts/${ref(target.id)}/sharing${rest}`, init, auth, folder);
}

export async function sharing(target: ShareTarget): Promise<Sharing> {
  return (await sharingCall<ApiSuccess<Sharing>>(target, "")).data;
}

export async function sharePeople(
  target: ShareTarget,
  input: { emails: string[]; role: ShareRole; notify: boolean; message?: string },
): Promise<SharingResponse> {
  const done = await sharingCall<SharingResponse>(target, "/people", {
    method: "POST",
    body: JSON.stringify(input),
  });
  forget(target.type === "artifact" ? target.id : undefined);
  return done;
}

/** A person's access: a role, or null to remove it (yours too: leaving answers nothing). */
export async function setShareRole(
  target: ShareTarget,
  entryId: string,
  role: ShareRole | null,
): Promise<ApiSuccess<Sharing> | null> {
  const done = await sharingCall<ApiSuccess<Sharing> | undefined>(
    target,
    `/people/${ref(entryId)}`,
    role ? { method: "PATCH", body: JSON.stringify({ role }) } : { method: "DELETE" },
  );
  forget(target.type === "artifact" ? target.id : undefined);
  forget();
  return done ?? null;
}

/** Anyone with the link: on as a viewer's or an editor's, or off (null). */
export async function setShareLink(
  target: ShareTarget,
  role: ShareRole | null,
): Promise<ApiSuccess<Sharing>> {
  const done = await sharingCall<ApiSuccess<Sharing>>(
    target,
    "/link",
    role ? { method: "PUT", body: JSON.stringify({ role }) } : { method: "DELETE" },
  );
  forget(target.type === "artifact" ? target.id : undefined);
  forget();
  return done;
}

export async function suggestPeople(query: string): Promise<Person[]> {
  const auth = await signedIn();
  const result = await request<ApiSuccess<Person[]>>(
    `${API}/people?q=${encodeURIComponent(query)}`,
    {},
    auth,
  );
  return result.data;
}

export async function me(): Promise<{ userId: string }> {
  const auth = await signedIn();
  if (!auth.cache.userId) {
    const result = await request<ApiSuccess<{ userId: string }>>(`${API}/me`, {}, auth);
    auth.cache.userId = result.data.userId;
  }
  return { userId: auth.cache.userId };
}
