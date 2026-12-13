import { toast } from "@otter/ui/components/toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { driveApi, type DrivePreview } from "../shared/api";
import { listed, previewQuery } from "../shared/documents";
import { errorText } from "../shared/hooks";

export function useDocument(id: string, folderId: string | undefined) {
  const qc = useQueryClient();
  const artifact = useQuery({
    queryKey: ["otter-drive", "artifact", id],
    queryFn: () => driveApi.artifact(id, folderId),
    placeholderData: () => listed(qc, id),
    retry: false,
  });
  const versions = useQuery({
    queryKey: ["otter-drive", "versions", id],
    queryFn: () => driveApi.versions(id, folderId),
    enabled: (artifact.data?.versionCount ?? 0) > 1,
    retry: false,
  });
  const [version, setVersion] = useState<number | null>(null);
  const current = artifact.data?.current?.number ?? null;
  const preview = useQuery({
    ...previewQuery(id, folderId, version ?? current),
    enabled: artifact.data !== undefined,
  });
  // An expired URL isn't opened; one already open stays up, though it ages past
  // its freshness (swapping it would reload the video or page, or blank it).
  const fresh = preview.data && "url" in preview.data && preview.isStale ? undefined : preview.data;
  // Kept for the version shown, and the current one it was (a new version replaces it).
  const [open, setOpen] = useState<{
    version: number | null;
    current: number | null;
    data: DrivePreview;
  } | null>(null);
  if (open && (open.version !== version || open.current !== current)) setOpen(null);
  const kept = open?.version === version && open.current === current ? open.data : undefined;
  if (fresh && !kept) setOpen({ version, current, data: fresh });
  const shown = kept ?? fresh;

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["otter-drive", "artifact", id] }),
      qc.invalidateQueries({ queryKey: ["otter-drive", "artifacts"] }),
      qc.invalidateQueries({ queryKey: ["otter-drive", "versions", id] }),
    ]);
  const reload = async () => {
    await qc.resetQueries({ queryKey: ["otter-drive", "preview", id] });
    setOpen(null);
    await refresh();
  };

  const promote = async (number: number) => {
    try {
      await driveApi.promoteVersion(id, folderId, number);
      setVersion(null);
      await reload();
      toast.success(`Version ${number} is current again`);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  async function rename(title: string) {
    const clean = title.trim();
    if (!artifact.data || !clean || clean === artifact.data.title) return;
    try {
      await driveApi.rename(id, folderId, clean);
      await refresh();
    } catch (error) {
      toast.error(errorText(error));
    }
  }

  return {
    artifact: artifact.data,
    error: artifact.error ?? preview.error,
    shown,
    versions: versions.data,
    version,
    setVersion,
    reload,
    promote,
    rename,
  };
}
