import * as S from "effect/Schema";
import { useQuery } from "@tanstack/react-query";
import { api } from "#/lib/api";

const readActor = S.decodeUnknownSync(S.Struct({ data: S.Struct({ roles: S.Array(S.String) }) }));

/** Your roles in a folder (the active one when no id is given). */
export function useFolderRole(folderId?: string, enabled = true) {
  const query = useQuery({
    enabled,
    queryKey: ["actor", folderId ?? "active"],
    queryFn: async () => readActor(await api("/api/v1/me", { folderId })),
    staleTime: 5 * 60_000,
  });
  const roles = query.data?.data.roles ?? [];

  return {
    canManage: roles.some((role) => ["owner", "admin"].includes(role)),
    canEdit: roles.some((role) => ["owner", "admin", "editor"].includes(role)),
    isOwner: roles.includes("owner"),
    roles,
    loading: query.isPending,
  };
}
