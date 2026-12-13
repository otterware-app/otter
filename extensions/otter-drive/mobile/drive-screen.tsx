import { Host, Menu, Picker, RNHostView, Text as SwiftText } from "@expo/ui/swift-ui";
import { pickerStyle, tag } from "@expo/ui/swift-ui/modifiers";
import { useNow } from "@otter/extension-agents/client/chat-shelves";
import {
  SHARED,
  driveApi,
  driveLabel,
  type DriveArtifact,
  type DriveFolder,
} from "@otter/extension-otter-drive/shared/api";
import {
  KINDS,
  NO_FILTERS,
  SORTS,
  filtering,
  folderTitle,
  type Filters,
  type Kind,
  type Sort,
} from "@otter/extension-otter-drive/shared/documents";
import {
  errorText,
  useDriveStatus,
  usePlace,
  useRefresh,
  type Place,
} from "@otter/extension-otter-drive/shared/hooks";
import { Button, IconButton } from "@otter/ui-native/components/button";
import { Chip } from "@otter/ui-native/components/chip";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Spinner } from "@otter/ui-native/components/spinner";
import { useTheme } from "@otter/ui-native/theme";
import { FlashList } from "@shopify/flash-list";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useEffect, useState, type ReactNode } from "react";
import { RefreshControl, ScrollView, View } from "react-native";

import { SearchField } from "@otter/extension-agents/mobile/chats/search-field";
import { TabEmptyState } from "@otter/otter-agents-mobile/extension-kit/frame/tab-empty-state";
import { useBottomBarInset } from "@otter/otter-agents-mobile/extension-kit/frame/tab-root";
import { toolbarMenuItems, useFolderActions, useUpload, type ActionGroups } from "./actions.tsx";
import { DriveMark, SharedMark } from "./drive-mark.tsx";
import { DocumentRow, FolderRow, documentHref } from "./rows.tsx";
import { readDrive, saveDrive, useDriveOwner } from "./use-drive.ts";

const FILTER_ROW_HEIGHT = 44;
const LIST_HEADER_PADDING_BOTTOM = 6;

export function DriveScreen() {
  const owner = useDriveOwner();
  return <DriveHome key={owner} owner={owner} />;
}

function DriveHome({ owner }: { owner: string | null }) {
  const [drive, setDrive] = useState(() => readDrive(owner));
  const choose = (id: string) => {
    setDrive(id);
    saveDrive(owner, id);
  };
  return <PlaceScreen owner={owner} location={drive} chooseDrive={choose} />;
}

export function FolderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const owner = useDriveOwner();
  return <PlaceScreen key={owner} owner={owner} location={id} />;
}

type Item = { kind: "folder"; folder: DriveFolder } | { kind: "document"; artifact: DriveArtifact };

function PlaceScreen({
  owner,
  location,
  chooseDrive,
}: {
  owner: string | null;
  location: string;
  chooseDrive?: (id: string) => void;
}) {
  const theme = useTheme();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const place = usePlace(location, filters);
  // Each time the folder's list comes in: its newest small documents are kept ahead.
  const listed = place.sharedWithMe ? null : (place.folder?.id ?? null);
  const { documents } = place;
  useEffect(() => {
    if (owner && listed && documents.length) void driveApi.prefetch(listed).catch(() => {});
  }, [owner, listed, documents]);
  const refresh = useRefresh();
  const inset = useBottomBarInset();
  const now = useNow(60_000);
  const [refreshing, setRefreshing] = useState(false);
  const [searching, setSearching] = useState(false);
  const update = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const folderId = place.folder?.id;
  const upload = useUpload(folderId, (id) => router.push(documentHref(id, folderId)));
  const folderActions = useFolderActions(place.folder ?? FALLBACK_FOLDER, {
    onCreated: (id) => router.push({ pathname: "/drive/folders/[id]", params: { id } }),
    onGone: () => router.back(),
  });

  const root = chooseDrive !== undefined;
  const title = place.sharedWithMe
    ? "Shared with me"
    : place.folder
      ? folderTitle(place.folder)
      : "Drive";
  const items: Item[] =
    !owner || place.error
      ? []
      : [
          ...place.subfolders.map((folder) => ({ kind: "folder" as const, folder })),
          ...place.documents.map((artifact) => ({ kind: "document" as const, artifact })),
        ];
  const newFolder = folderActions.flat().find((a) => a.id === "new");
  // A drive's own menu is its members' (Settings has the rest); a folder's is all of it. New
  // folder is under +.
  const groups: ActionGroups =
    place.folder && (!root || place.folder.kind === "shared")
      ? folderActions.map((g) => g.filter((a) => a.id !== "new"))
      : [];

  return (
    <>
      <Stack.Screen options={{ title: root ? "Drive" : title }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          icon={searching ? "xmark" : "magnifyingglass"}
          accessibilityLabel={searching ? "Close search" : "Search documents"}
          onPress={() => {
            if (searching) update({ query: "" });
            setSearching(!searching);
          }}
        />
        {place.writable ? (
          <Stack.Toolbar.Menu icon="plus" accessibilityLabel="Add">
            <Stack.Toolbar.MenuAction icon="doc" onPress={upload.files}>
              Upload a file
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction icon="photo" onPress={upload.photos}>
              Upload photos
            </Stack.Toolbar.MenuAction>
            {newFolder && "run" in newFolder ? (
              <Stack.Toolbar.MenuAction icon="folder.badge.plus" onPress={newFolder.run}>
                New folder
              </Stack.Toolbar.MenuAction>
            ) : null}
          </Stack.Toolbar.Menu>
        ) : null}
        <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="More">
          <Stack.Toolbar.Menu inline title="Sort by">
            {(Object.keys(SORTS) as Sort[]).map((sort) => (
              <Stack.Toolbar.MenuAction
                key={sort}
                isOn={filters.sort === sort}
                onPress={() => update({ sort })}
              >
                {SORTS[sort]}
              </Stack.Toolbar.MenuAction>
            ))}
          </Stack.Toolbar.Menu>
          {toolbarMenuItems(groups)}
          {root ? (
            <Stack.Toolbar.Menu inline>
              <Stack.Toolbar.MenuAction
                icon="gearshape"
                onPress={() => router.push("/settings/drive")}
              >
                Otter Drive settings
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          ) : null}
        </Stack.Toolbar.Menu>
        {root ? (
          <Stack.Toolbar.Button
            icon="gearshape"
            accessibilityLabel="Settings"
            onPress={() => router.push("/settings")}
          />
        ) : null}
      </Stack.Toolbar>
      <View style={{ flex: 1, backgroundColor: theme.colors.canvas }}>
        <FlashList
          data={items}
          bounces={items.length > 0}
          keyExtractor={(item) =>
            item.kind === "folder" ? `f:${item.folder.id}` : item.artifact.id
          }
          getItemType={(item) => item.kind}
          // A document changed elsewhere comes in at the top, where it's seen; nothing scrolls.
          maintainVisibleContentPosition={{ disabled: true }}
          extraData={now}
          contentInsetAdjustmentBehavior="automatic"
          contentInset={{ bottom: inset }}
          scrollIndicatorInsets={{ bottom: inset }}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void refresh().finally(() => setRefreshing(false));
              }}
            />
          }
          ListHeaderComponent={
            <View style={{ paddingBottom: LIST_HEADER_PADDING_BOTTOM }}>
              {searching ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 6 }}>
                  <SearchField
                    prompt={`Search ${title}`}
                    text={filters.query}
                    onChange={(query) => update({ query })}
                    autoFocus
                  />
                </View>
              ) : null}
              <FilterChips
                place={place}
                filters={filters}
                update={update}
                chooseDrive={chooseDrive}
              />
            </View>
          }
          ListEmptyComponent={
            <Empty
              place={place}
              filters={filters}
              clear={() => setFilters({ ...NO_FILTERS, sort: filters.sort })}
              retry={() => void refresh()}
            />
          }
          renderItem={({ item }) => {
            if (item.kind === "folder") return <FolderRow folder={item.folder} />;
            return (
              <DocumentRow artifact={item.artifact} folderId={folderId} now={now} owner={owner} />
            );
          }}
        />
      </View>
    </>
  );
}

/** For the hooks' sake while the folders load: a folder with nothing to offer. */
const FALLBACK_FOLDER: DriveFolder = {
  id: "",
  name: "",
  slug: "",
  parentId: null,
  kind: "personal",
  role: "viewer",
  shared: false,
};

/** The drive (at the tab's top), then the filters: chips that open the system's menu, as Scheduled's. */
function FilterChips({
  place,
  filters,
  update,
  chooseDrive,
}: {
  place: Place;
  filters: Filters;
  update: (patch: Partial<Filters>) => void;
  chooseDrive?: (id: string) => void;
}) {
  const status = useDriveStatus();
  const sharedOn = !(status.data?.hidden ?? []).includes(SHARED);
  const here = place.sharedWithMe ? SHARED : (place.drive?.id ?? "");
  const drives = [
    ...place.drives.map((d) => ({ value: d.id, label: driveLabel(d) })),
    ...(sharedOn ? [{ value: SHARED, label: "Shared with me" }] : []),
  ];
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0 }}
      contentContainerStyle={{
        height: FILTER_ROW_HEIGHT,
        paddingHorizontal: 16,
        gap: 8,
        alignItems: "center",
      }}
    >
      {chooseDrive && drives.length > 0 ? (
        <ChipMenu
          label="Drive"
          chip={
            <Chip
              variant="glass"
              selected
              text={drives.find((d) => d.value === here)?.label ?? "My Drive"}
              leading={
                place.sharedWithMe ? (
                  <SharedMark size={16} />
                ) : place.drive ? (
                  <DriveMark folder={place.drive} size={16} />
                ) : undefined
              }
            />
          }
          value={here}
          options={drives}
          onChange={chooseDrive}
        />
      ) : null}
      <ChipMenu
        label="Type"
        chip={
          <Chip
            variant="glass"
            text={filters.kind ? KINDS[filters.kind].label : "Type"}
            selected={filters.kind !== null}
          />
        }
        value={filters.kind ?? ""}
        options={[
          { value: "", label: "Any type" },
          ...(Object.keys(KINDS) as Kind[]).map((k) => ({ value: k, label: KINDS[k].label })),
        ]}
        onChange={(kind) => update({ kind: (kind || null) as Kind | null })}
      />
      <Chip
        text="This week"
        selected={filters.recent}
        onPress={() => update({ recent: !filters.recent })}
      />
      {place.sharedWithMe ? null : (
        <Chip
          text="Archived"
          selected={filters.archived}
          onPress={() => update({ archived: !filters.archived })}
        />
      )}
      {filtering(filters) || filters.archived ? (
        <IconButton
          icon="xmark.circle.fill"
          label="Show all"
          variant="ghost-muted"
          style={{ alignSelf: "center" }}
          onPress={() => update({ kind: null, recent: false, archived: false, query: "" })}
        />
      ) : null}
    </ScrollView>
  );
}

/** A chip that opens a menu of choices, the chosen one checked (SwiftUI's `Menu { Picker }`). */
function ChipMenu({
  label,
  chip,
  value,
  options,
  onChange,
}: {
  label: string;
  chip: ReactNode;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Host matchContents>
      <Menu
        label={
          <RNHostView matchContents>
            <View pointerEvents="none">{chip}</View>
          </RNHostView>
        }
      >
        <Picker
          label={label}
          selection={value}
          onSelectionChange={(next: string) => onChange(next)}
          modifiers={[pickerStyle("inline")]}
        >
          {options.map((o) => (
            <SwiftText key={o.value} modifiers={[tag(o.value)]}>
              {o.label}
            </SwiftText>
          ))}
        </Picker>
      </Menu>
    </Host>
  );
}

function Empty({
  place,
  filters,
  clear,
  retry,
}: {
  place: Place;
  filters: Filters;
  clear: () => void;
  retry: () => void;
}) {
  const body = place.error ? (
    <EmptyState
      icon="exclamationmark.triangle"
      title="Couldn't load your documents"
      description={errorText(place.error)}
      actions={<Button title="Retry" variant="secondary" onPress={retry} />}
    />
  ) : place.loading ? (
    <Spinner />
  ) : filtering(filters) ? (
    <EmptyState
      title="No documents match"
      actions={<Button title="Show all" variant="ghost-muted" onPress={clear} />}
    />
  ) : filters.archived ? (
    <EmptyState icon="archivebox" title="Nothing archived" />
  ) : place.sharedWithMe ? (
    <EmptyState icon="person.2" title="Nothing's been shared with you yet" />
  ) : null;
  if (body) return <View style={{ paddingTop: 80, alignItems: "center" }}>{body}</View>;
  return (
    <TabEmptyState
      headerHeight={FILTER_ROW_HEIGHT + LIST_HEADER_PADDING_BOTTOM}
      icon="doc.on.doc"
      title="No documents yet"
      description="What your agents publish with the Otter Drive CLI, and what you upload, shows up here."
    />
  );
}
