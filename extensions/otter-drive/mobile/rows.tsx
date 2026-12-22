import { dayText } from "@otter/extension-agents/client/chat-time";
import {
  driveApi,
  type DriveArtifact,
  type DriveFolder,
} from "@otter/extension-otter-drive/shared/api";
import {
  KINDS,
  documentAccess,
  kindOf,
  type Kind,
} from "@otter/extension-otter-drive/shared/documents";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { SwipeRow } from "@otter/ui-native/components/swipe-row";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { Link, router, type Href } from "expo-router";
import { memo, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { HeldRow } from "@otter/otter-agents-mobile/extension-kit/frame/held-row";
import { openedPage } from "./pages.ts";
import { documentPreview, documentStream, previewTarget, thumbnailQuery } from "./document.ts";
import { useDriveChange } from "./use-drive.ts";
import {
  linkMenuItems,
  rowActions,
  useDocumentActions,
  useFolderActions,
  useFolderList,
  type ActionGroups,
} from "./actions.tsx";

const KIND_ICONS: Record<Kind, IconName> = {
  documents: "doc.text",
  spreadsheets: "tablecells",
  pages: "globe",
  pdfs: "doc.richtext",
  images: "photo",
  videos: "film",
  other: "shippingbox",
};

const TILE = 44;

/** Where a document's row and menu lead: its screen, with the folder it was listed in. */
export const documentHref = (id: string, folderId: string | undefined): Href => ({
  pathname: "/drive/documents/[id]",
  params: { id, ...(folderId ? { folder: folderId } : {}) },
});

/** A row the Files app's way: a tile, a name and what it is; touch and hold for what to do with it. */
function Row({
  href,
  tile,
  title,
  trailing,
  lines,
  groups,
  swipe,
  warm,
}: {
  href: Href;
  tile: ReactNode;
  title: string;
  trailing?: ReactNode;
  lines: ReactNode;
  groups: ActionGroups;
  swipe?: Parameters<typeof SwipeRow>[0]["trailing"];
  /** As a finger lands on it: what opening it will need. */
  warm?: () => void;
}) {
  const theme = useTheme();
  return (
    <HeldRow open={() => router.push(href)} actions={rowActions(groups)}>
      <SwipeRow trailing={swipe}>
        <Link href={href} asChild>
          <Link.Trigger>
            <Pressable accessibilityRole="button" onPressIn={warm}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  paddingHorizontal: 16,
                  paddingVertical: 9,
                  backgroundColor: theme.colors.canvas,
                }}
              >
                <View
                  style={{
                    width: TILE,
                    height: TILE,
                    borderRadius: 10,
                    borderCurve: "continuous",
                    overflow: "hidden",
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: alpha(theme.colors.foreground, 0.06),
                  }}
                >
                  {tile}
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text size="base" weight="medium" numberOfLines={1} style={{ flex: 1 }}>
                      {title}
                    </Text>
                    {trailing}
                  </View>
                  {lines}
                </View>
              </View>
            </Pressable>
          </Link.Trigger>
          <Link.Preview style={{ backgroundColor: theme.colors.canvas }} />
          <Link.Menu>{linkMenuItems(groups)}</Link.Menu>
        </Link>
      </SwipeRow>
    </HeldRow>
  );
}

export const FolderRow = memo(function FolderRow({ folder }: { folder: DriveFolder }) {
  const groups = useFolderActions(folder);
  return (
    <Row
      href={{ pathname: "/drive/folders/[id]", params: { id: folder.id } }}
      tile={<Icon name="folder.fill" size={20} color="primary" />}
      title={folder.name}
      trailing={
        folder.shared ? <Icon name="person.2.fill" size={11} color="faintForeground" /> : null
      }
      lines={
        <Text size="body" color="mutedForeground" numberOfLines={1}>
          Folder
        </Text>
      }
      groups={groups}
    />
  );
});

/**
 * A document's picture: its thumbnail, else its kind's symbol. Drive serves thumbnails same-site
 * only: one that won't load comes through core instead, as the web's cards do.
 */
function Thumbnail({
  artifact: a,
  owner,
  size,
}: {
  artifact: DriveArtifact;
  owner: string | null;
  size: number;
}) {
  const [refused, setRefused] = useState<string | null>(null);
  const direct = a.thumbnailUrl !== refused;
  const query = thumbnailQuery(owner, a);
  const cacheKey = JSON.stringify(query.queryKey);
  const fetched = useQuery({
    ...query,
    enabled: !!owner && !!a.thumbnailUrl && !direct,
  });
  const src = !owner || !a.thumbnailUrl ? null : direct ? a.thumbnailUrl : (fetched.data ?? null);
  if (!src) return <Icon name={KIND_ICONS[kindOf(a)]} size={size * 0.42} color="mutedForeground" />;
  return (
    <Image
      source={{ uri: src, cacheKey }}
      recyclingKey={cacheKey}
      contentFit="cover"
      contentPosition="top"
      transition={0}
      onError={() => setRefused(a.thumbnailUrl)}
      style={{ width: size, height: size }}
    />
  );
}

export const DocumentRow = memo(function DocumentRow({
  artifact: a,
  folderId,
  owner,
  now,
}: {
  artifact: DriveArtifact;
  folderId: string | undefined;
  owner: string | null;
  now: number;
}) {
  const theme = useTheme();
  const startChange = useDriveChange(a.id);
  const qc = useQueryClient();
  const groups = useDocumentActions(a, { folderId });
  const { canEdit } = documentAccess(a, useFolderList());
  const subtitle = a.description || a.current?.entryPath || "";
  const meta = [
    KINDS[kindOf(a)].one,
    a.shared ? "Shared" : null,
    a.versionCount > 1 ? `v${a.current?.number ?? a.versionCount}` : null,
    a.archived ? "Archived" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Row
      href={documentHref(a.id, folderId)}
      tile={<Thumbnail artifact={a} size={TILE} owner={owner} />}
      title={a.title}
      trailing={
        <Text size="sm" color="faintForeground" tabular>
          {dayText(Date.parse(a.updatedAt), now, null)}
        </Text>
      }
      lines={
        <>
          {subtitle ? (
            <Text size="body" color="mutedForeground" numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
          <Text size="sm" color="faintForeground" numberOfLines={1}>
            {meta}
          </Text>
        </>
      }
      groups={groups}
      warm={() => {
        if (!owner) return;
        const preview = previewTarget({ owner, id: a.id, folderId }, a, null);
        if (!preview) return;
        if (preview.video) void qc.prefetchQuery(documentStream(preview.target));
        else if (!openedPage(qc, preview.target))
          void qc.prefetchQuery(documentPreview(preview.target));
      }}
      swipe={
        canEdit
          ? {
              title: a.archived ? "Restore" : "Archive",
              icon: a.archived ? "arrow.uturn.backward" : "archivebox",
              tint: theme.colors.primary,
              onPerform: () =>
                void startChange()(
                  () => driveApi.setArchived(a.id, folderId, !a.archived),
                  a.archived ? "Restored" : "Archived",
                ),
            }
          : undefined
      }
    />
  );
});
