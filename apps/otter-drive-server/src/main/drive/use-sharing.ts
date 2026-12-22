import * as S from "effect/Schema";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  sharingResponseSchema,
  type AccessEntry,
  type CreateSharesInput,
  type ShareRole,
} from "@otter/contracts/drive";
import { api } from "#/lib/api";
import { authClient } from "#/lib/auth-client";
import { toast } from "@/ui/toast";
import { announceSharingChanged } from "../folders";

const readSharingResponse = S.decodeUnknownSync(sharingResponseSchema);

export type ShareTarget =
  | { type: "folder"; id: string; name: string }
  | {
      type: "artifact";
      id: string;
      name: string;
      /** The document's own link, copied while only people with access can open it. */
      url: string;
      /** The folder you reach it through, if it's one of yours. */
      folderId?: string | undefined;
    };

export function useSharing(target: ShareTarget, onDone: () => void) {
  const queryClient = useQueryClient();
  const userId = authClient.useSession().data?.user.id;
  const collection = target.type === "folder" ? "folders" : "artifacts";
  const path = `/api/v1/${collection}/${encodeURIComponent(target.id)}/sharing`;
  const folderId = target.type === "artifact" ? target.folderId : undefined;
  const queryKey = ["sharing", target.type, target.id];
  const sharing = useQuery({
    queryKey,
    queryFn: async () => readSharingResponse(await api(path, { folderId })).data,
  });
  const [busy, setBusy] = useState(false);

  async function change(request: () => Promise<unknown>, leaving = false) {
    setBusy(true);
    try {
      const result = await request();
      // Removing yourself returns 204. The resource may no longer be readable.
      if (leaving) {
        announceSharingChanged();
        toast.success(`Removed “${target.name}” from Shared with me`);
        onDone();
        return null;
      }
      const response = readSharingResponse(result);
      queryClient.setQueryData(queryKey, response.data);
      announceSharingChanged();
      void queryClient.invalidateQueries({ queryKey: ["artifacts"] });
      return response;
    } catch (reason) {
      toast.error(leaving ? "Couldn’t remove your access" : "Couldn’t change sharing", {
        description: reason instanceof Error ? reason.message : String(reason),
      });
      return null;
    } finally {
      setBusy(false);
    }
  }

  function invite(input: CreateSharesInput) {
    return change(() =>
      api(`${path}/people`, {
        method: "POST",
        folderId,
        body: JSON.stringify(input),
      }),
    );
  }

  function setPersonRole(entry: AccessEntry, next: ShareRole | null) {
    if (next === entry.role) return;
    const leaving = next === null && entry.userId === userId;
    void change(
      () =>
        api(`${path}/people/${encodeURIComponent(entry.id)}`, {
          method: next ? "PATCH" : "DELETE",
          folderId,
          ...(next ? { body: JSON.stringify({ role: next }) } : {}),
        }),
      leaving,
    );
  }

  function setLink(next: ShareRole | null) {
    void change(() =>
      api(`${path}/link`, {
        method: next ? "PUT" : "DELETE",
        folderId,
        ...(next ? { body: JSON.stringify({ role: next }) } : {}),
      }),
    );
  }

  return {
    data: sharing.data,
    error: sharing.error?.message ?? null,
    busy,
    userId,
    invite,
    setPersonRole,
    setLink,
  };
}
