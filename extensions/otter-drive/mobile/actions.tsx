import { useAgentProviders } from "@otter/extension-agents/client/agent-providers";
import { newChat, setDraft } from "@otter/extension-agents/client/chat-store";
import { host } from "@otter/client/host";
import {
  driveApi,
  type DriveArtifact,
  type DriveFolder,
} from "@otter/extension-otter-drive/shared/api";
import {
  documentAccess,
  folderAccess,
  folderDestinations,
} from "@otter/extension-otter-drive/shared/documents";
import { errorText, useDriveStatus, useFolders } from "@otter/extension-otter-drive/shared/hooks";
import type { IconName } from "@otter/ui-native/components/icon";
import { useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import * as ImagePicker from "expo-image-picker";
import { Link, Stack, router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { ActionSheetIOS, Alert } from "react-native";

import type { RowAction } from "@otter/otter-agents-mobile/extension-kit/frame/held-row";
import { openChat } from "@otter/otter-agents-mobile/extension-kit/frame/navigation";
import { useDriveChange } from "./use-drive.ts";

/** Something to do to a document or folder: a menu's entry, or a submenu of more. */
export type DriveAction =
  | { id: string; title: string; icon: IconName; run: () => void; destructive?: boolean }
  | { id: string; title: string; icon: IconName; items: DriveAction[] };

/** A menu's entries, in groups the menu divides. */
export type ActionGroups = DriveAction[][];

const notice = (tone: "success" | "error", title: string) => host().notice({ tone, title });

const copy = (text: string, done: string) =>
  void Clipboard.setStringAsync(text).then(
    () => notice("success", done),
    () => notice("error", "Couldn't copy it."),
  );

/** Asks for a name, as a folder's or a document's (the system's text prompt). */
function askName(title: string, action: string, initial: string, then: (name: string) => void) {
  Alert.prompt(
    title,
    undefined,
    [
      { text: "Cancel", style: "cancel" },
      {
        text: action,
        isPreferred: true,
        onPress: (value?: string) => {
          const name = value?.trim();
          if (name && name !== initial.trim()) then(name);
        },
      },
    ],
    "plain-text",
    initial,
  );
}

/** Asks before something that can't be undone. */
function confirm(title: string, message: string, action: string, then: () => void) {
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title,
      message,
      options: [action, "Cancel"],
      destructiveButtonIndex: 0,
      cancelButtonIndex: 1,
    },
    (index) => index === 0 && then(),
  );
}

export function useFolderList(): DriveFolder[] {
  const status = useDriveStatus();
  return useFolders(status.data?.connected === true).data ?? [];
}

/** Opens a document's or folder's sharing (a shared drive's: its members). */
export function openShare(target: {
  type: "artifact" | "folder";
  id: string;
  name: string;
  folderId?: string;
  url?: string;
}) {
  router.push({
    pathname: "/drive/share",
    params: {
      type: target.type,
      id: target.id,
      name: target.name,
      ...(target.folderId ? { folder: target.folderId } : {}),
      ...(target.url ? { url: target.url } : {}),
    },
  });
}

/** Saves a version's file (or its files, zipped) through the share sheet: Save to Files and the rest. */
function save(a: DriveArtifact, folderId: string | undefined, version?: number) {
  const close = host().notice({ tone: "info", title: `Getting ${a.title}…`, timeout: 0 });
  void driveApi.download(a.id, folderId, version).then(close, (error: unknown) => {
    close();
    notice("error", errorText(error));
  });
}

/**
 * What can be done to a document (the web's `useDocumentActions`): share it, ask an agent about
 * it, keep a copy; rename, replace or move it; archive it, and once archived delete it for good.
 */
export function useDocumentActions(
  a: DriveArtifact,
  options: { folderId: string | undefined; version?: number | null; onGone?: () => void },
): ActionGroups {
  const startChange = useDriveChange(a.id);
  const list = useFolderList();
  const selected = useAgentProviders().data?.selected;
  const { folderId, version, onGone } = options;
  const { canEdit, owner, destinations } = documentAccess(a, list);
  return [
    [
      {
        id: "share",
        title: "Share…",
        icon: "person.badge.plus",
        run: () => openShare({ type: "artifact", id: a.id, name: a.title, folderId, url: a.url }),
      },
      ...(selected
        ? [
            {
              id: "ask",
              title: "Ask an agent",
              icon: "sparkles" as const,
              run: () => {
                const chat = newChat(selected);
                setDraft(chat, `My Otter Drive document “${a.title}”: ${a.url}\n\n`);
                openChat(chat);
              },
            },
          ]
        : []),
      { id: "link", title: "Copy link", icon: "link", run: () => copy(a.url, "Link copied") },
      {
        id: "open",
        title: "Open in Otter Drive",
        icon: "safari",
        run: () => void WebBrowser.openBrowserAsync(a.url),
      },
      {
        id: "save",
        title: "Save or share",
        icon: "square.and.arrow.up",
        run: () => save(a, folderId, version ?? undefined),
      },
    ],
    [
      ...(canEdit && !a.archived
        ? [
            {
              id: "rename",
              title: "Rename…",
              icon: "pencil" as const,
              run: () => {
                const run = startChange();
                askName(
                  "Rename",
                  "Rename",
                  a.title,
                  (title) => void run(() => driveApi.rename(a.id, folderId, title)),
                );
              },
            },
            {
              id: "version",
              title: "Upload new version…",
              icon: "arrow.up.doc" as const,
              run: () =>
                void startChange()(() => driveApi.uploadVersion(a.id, folderId)).then((result) => {
                  const number = result?.value?.current?.number;
                  if (number) notice("success", `Uploaded version ${number}`);
                }),
            },
          ]
        : []),
      ...(destinations.length
        ? [
            {
              id: "move",
              title: "Move to",
              icon: "folder" as const,
              items: destinations.map(({ folder: f, path }) => ({
                id: f.id,
                title: path,
                icon: "folder" as const,
                run: () =>
                  void startChange()(
                    () => driveApi.move(a.id, folderId, f.id),
                    `Moved to ${path}`,
                  ).then((ok) => ok && onGone?.()),
              })),
            },
          ]
        : []),
    ],
    [
      ...(canEdit
        ? [
            {
              id: "archive",
              title: a.archived ? "Restore" : "Archive",
              icon: (a.archived ? "arrow.uturn.backward" : "archivebox") as IconName,
              run: () =>
                void startChange()(
                  () => driveApi.setArchived(a.id, folderId, !a.archived),
                  a.archived ? "Restored" : "Archived",
                ).then((ok) => ok && !a.archived && onGone?.()),
            },
          ]
        : []),
      ...(a.archived && owner
        ? [
            {
              id: "delete",
              title: "Delete permanently…",
              icon: "trash" as const,
              destructive: true,
              run: () => {
                const run = startChange();
                confirm(
                  `Delete “${a.title}” permanently?`,
                  "Every version is deleted, and its links stop working. This can't be undone.",
                  "Delete permanently",
                  () =>
                    void run(
                      () => driveApi.deletePermanently(a.id, folderId),
                      `Deleted “${a.title}”`,
                    ).then((ok) => ok && onGone?.()),
                );
              },
            },
          ]
        : []),
    ],
  ];
}

/** What can be done to a folder: add one in it, share it, rename, move or delete it. */
export function useFolderActions(
  folder: DriveFolder,
  options: { onCreated?: (id: string) => void; onGone?: () => void } = {},
): ActionGroups {
  const startChange = useDriveChange(folder.id);
  const qc = useQueryClient();
  const list = useFolderList();
  const access = folderAccess(folder);
  const destinations = access.own ? folderDestinations(list, folder) : [];
  return [
    [
      ...(access.writable
        ? [
            {
              id: "new",
              title: "New folder…",
              icon: "folder.badge.plus" as const,
              run: () => {
                const run = startChange();
                askName("New folder", "Create", "", (name) => {
                  // Opened once the folders fetched again have it: before, its place isn't known.
                  void run(() => driveApi.createFolder(folder.id, name), `Created “${name}”`).then(
                    (result) => {
                      const id = result?.value.id;
                      const listed = qc
                        .getQueryData<DriveFolder[]>(["otter-drive", "folders"])
                        ?.some((f) => f.id === id);
                      if (id && listed) options.onCreated?.(id);
                    },
                  );
                });
              },
            },
          ]
        : []),
      ...(access.shareable
        ? [
            {
              id: "share",
              title: folder.kind === "shared" ? "Manage members…" : "Share…",
              icon: (folder.kind === "shared" ? "person.2" : "person.badge.plus") as IconName,
              run: () => openShare({ type: "folder", id: folder.id, name: folder.name }),
            },
          ]
        : []),
    ],
    [
      ...(access.renamable
        ? [
            {
              id: "rename",
              title: "Rename…",
              icon: "pencil" as const,
              run: () => {
                const run = startChange();
                askName(
                  "Rename folder",
                  "Rename",
                  folder.name,
                  (name) => void run(() => driveApi.updateFolder(folder.id, { name })),
                );
              },
            },
          ]
        : []),
      ...(destinations.length
        ? [
            {
              id: "move",
              title: "Move to",
              icon: "folder" as const,
              items: destinations.map((d) => ({
                id: d.id,
                title: d.path,
                icon: "folder" as const,
                run: () =>
                  void startChange()(
                    () => driveApi.updateFolder(folder.id, { parentId: d.id }),
                    `Moved to ${d.path}`,
                  ),
              })),
            },
          ]
        : []),
    ],
    access.own
      ? [
          {
            id: "delete",
            title: "Delete…",
            icon: "trash" as const,
            destructive: true,
            run: () => {
              const run = startChange();
              confirm(
                `Delete “${folder.name}”?`,
                "Only an empty folder can be deleted: move or archive what's in it first.",
                "Delete",
                () =>
                  void run(() => driveApi.deleteFolder(folder.id), "Folder deleted").then(
                    (ok) => ok && options.onGone?.(),
                  ),
              );
            },
          },
        ]
      : [],
  ];
}

/** As JPEG where they're HEIC, as the composer takes them. */
const PHOTOS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ["images"],
  allowsMultipleSelection: true,
  base64: true,
  preferredAssetRepresentationMode:
    ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
};

/** Adding to a folder: files from Files, or photos, each a new document. */
export function useUpload(folderId: string | undefined, opened?: (id: string) => void) {
  const startChange = useDriveChange(folderId);
  const finish = async (
    run: ReturnType<typeof startChange>,
    work: (id: string, current: () => boolean) => Promise<DriveArtifact[]>,
  ) => {
    if (!folderId) return;
    const result = await run(async (current) => {
      const close = host().notice({ tone: "info", title: "Uploading…", timeout: 0 });
      try {
        return await work(folderId, current);
      } finally {
        close();
      }
    });
    const done = result?.value;
    if (!done?.length) return;
    notice(
      "success",
      done.length === 1 ? `Uploaded “${done[0]!.title}”` : `Uploaded ${done.length} documents`,
    );
    if (done.length === 1) opened?.(done[0]!.id);
  };

  return {
    files: () => void finish(startChange(), driveApi.uploadPicked),
    photos: () => {
      const run = startChange();
      void ImagePicker.launchImageLibraryAsync(PHOTOS).then(
        (picked) => {
          if (picked.canceled) return;
          return finish(run, async (id, current) => {
            const done: DriveArtifact[] = [];
            for (const [i, photo] of picked.assets.entries()) {
              if (!current()) break;
              if (!photo.base64) continue;
              done.push(
                await driveApi.uploadBytes(id, {
                  name: photo.fileName ?? `Photo ${i + 1}.jpg`,
                  type: photo.mimeType ?? "image/jpeg",
                  base64: photo.base64,
                }),
              );
            }
            return done;
          });
        },
        (error: unknown) => notice("error", errorText(error)),
      );
    },
  };
}

const shown = (groups: ActionGroups) => groups.filter((g) => g.length > 0);

/** What VoiceOver offers on a row: the entries that act at once (not submenus). */
export const rowActions = (groups: ActionGroups): RowAction[] =>
  groups
    .flat()
    .flatMap((a) => ("run" in a ? [{ name: a.title.replace(/…$/, ""), run: a.run }] : []));

/**
 * The entries of a row's touch-and-hold menu (`Link.Menu`), as elements: the menus read their
 * children as they are, not what a component of ours would render.
 */
export function linkMenuItems(groups: ActionGroups) {
  const item = (a: DriveAction) =>
    "items" in a ? (
      <Link.Menu key={a.id} title={a.title} icon={a.icon}>
        {a.items.map(item)}
      </Link.Menu>
    ) : (
      <Link.MenuAction key={a.id} icon={a.icon} destructive={a.destructive} onPress={a.run}>
        {a.title}
      </Link.MenuAction>
    );
  return shown(groups).map((group, i) => (
    // oxlint-disable-next-line react/no-array-index-key -- a menu's groups are its positions.
    <Link.Menu key={i} inline>
      {group.map(item)}
    </Link.Menu>
  ));
}

/** The entries of a toolbar's menu (`Stack.Toolbar.Menu`), as elements, as `linkMenuItems`. */
export function toolbarMenuItems(groups: ActionGroups) {
  const item = (a: DriveAction) =>
    "items" in a ? (
      <Stack.Toolbar.Menu key={a.id} title={a.title} icon={a.icon}>
        {a.items.map(item)}
      </Stack.Toolbar.Menu>
    ) : (
      <Stack.Toolbar.MenuAction
        key={a.id}
        icon={a.icon}
        destructive={a.destructive}
        onPress={a.run}
      >
        {a.title}
      </Stack.Toolbar.MenuAction>
    );
  return shown(groups).map((group, i) => (
    // oxlint-disable-next-line react/no-array-index-key -- a menu's groups are its positions.
    <Stack.Toolbar.Menu key={i} inline>
      {group.map(item)}
    </Stack.Toolbar.Menu>
  ));
}
