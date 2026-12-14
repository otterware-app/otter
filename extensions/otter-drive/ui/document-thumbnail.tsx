import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FileTypeIcon,
  FileVideoCameraIcon,
  GlobeIcon,
  PackageIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { cn } from "@otter/ui/lib/utils";

import { driveApi, type DriveArtifact } from "../shared/api";
import { kindOf, previewQuery, type Kind } from "../shared/documents";

export const KIND_ICONS: Record<Kind, ComponentType<{ className?: string }>> = {
  documents: FileTextIcon,
  spreadsheets: FileSpreadsheetIcon,
  pages: GlobeIcon,
  pdfs: FileTypeIcon,
  images: FileImageIcon,
  videos: FileVideoCameraIcon,
  other: PackageIcon,
};

export function useWarmPreview({ id, folderId, current }: DriveArtifact) {
  const qc = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    onPointerEnter: () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(
        () =>
          void qc.prefetchQuery(previewQuery(id, folderId || undefined, current?.number ?? null)),
        120,
      );
    },
    onPointerLeave: () => clearTimeout(timer.current),
  };
}

export function DocumentThumbnail({
  artifact,
  card = false,
}: {
  artifact: DriveArtifact;
  card?: boolean;
}) {
  const { id, folderId, thumbnailUrl: url } = artifact;
  const [refused, setRefused] = useState<string | null>(null);
  const direct = url !== refused;
  const fetched = useQuery({
    queryKey: [
      "otter-drive",
      "thumbnail",
      id,
      folderId,
      artifact.current?.number ?? artifact.updatedAt,
    ],
    queryFn: () => driveApi.thumbnail(id, folderId || undefined),
    enabled: url !== null && !direct,
    retry: false,
    staleTime: (query) => (query.state.data ? 4 * 60_000 : 0),
  });
  const src = !url ? null : direct ? url : fetched.data;
  if (src) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={() => setRefused(url)}
        className={cn(
          "size-full object-cover object-top",
          card &&
            "motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-[1.02]",
        )}
      />
    );
  }
  const KindIcon = KIND_ICONS[kindOf(artifact)];
  if (!card) return <KindIcon className="size-4 text-sidebar-muted-foreground" />;
  const filename = artifact.current?.entryPath.split("/").pop();
  return (
    <div className="flex size-full flex-col items-center justify-center gap-2 p-4">
      <KindIcon aria-hidden className="size-8 shrink-0 text-muted-foreground" />
      {filename ? (
        <span className="max-w-full truncate text-xs font-medium text-foreground">{filename}</span>
      ) : null}
      {artifact.description ? (
        <span className="line-clamp-3 text-center text-xs text-pretty wrap-anywhere text-muted-foreground">
          {artifact.description}
        </span>
      ) : null}
    </div>
  );
}
