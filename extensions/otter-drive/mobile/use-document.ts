import { driveApi } from "@otter/extension-otter-drive/shared/api";
import { listed } from "@otter/extension-otter-drive/shared/documents";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useDriveChange } from "./use-drive.ts";
import { artifactQuery, versionsQuery, type DocumentRef } from "./document.ts";

export function useDocument(ref: DocumentRef) {
  const client = useQueryClient();
  const artifact = useQuery(artifactQuery(ref));
  // A list can open locally kept versions while offline.
  const document = artifact.data ?? listed(client, ref.id);
  const versions = useQuery({
    ...versionsQuery(ref),
    enabled: (document?.versionCount ?? 0) > 1,
  });
  const [selected, setSelected] = useState<number | null>(null);
  const current = document?.current?.number;
  if (selected === current) setSelected(null);
  const version = selected === current ? null : selected;
  const choose = (number: number) => setSelected(number === current ? null : number);

  const startChange = useDriveChange(ref.id);
  const promoting = useRef(false);
  async function promote() {
    if (version === null || promoting.current) return;
    promoting.current = true;
    try {
      const ok = await startChange()(
        () => driveApi.promoteVersion(ref.id, ref.folderId, version),
        `Version ${version} is current again`,
      );
      if (ok) setSelected((value) => (value === version ? null : value));
    } finally {
      promoting.current = false;
    }
  }

  return {
    document,
    error: artifact.error,
    retry: () => void artifact.refetch(),
    versions: versions.data ?? [],
    version,
    choose,
    promote:
      document?.role && document.role !== "viewer" && !document.archived && version !== null
        ? () => void promote()
        : undefined,
  };
}
