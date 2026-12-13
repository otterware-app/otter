import { useMemo, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueries } from "@tanstack/react-query";
import {
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  SettingsIcon,
  SunIcon,
  SunMoonIcon,
  UploadIcon,
  UsersIcon,
  FolderIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import { rankMatches, type PaletteSearchItem } from "@otter/shared/palette-search";
import { useDrive } from "../drive-context";
import { shortcutLabel, type KeybindingCommand } from "../keybindings/commands";
import { PaneIcon } from "../top-bar";
import { folderLabel, folderPath, useSharedWithMe } from "../folders";
import { KIND_META, documentKind, documentsQuery, formatListDate } from "./documents";
import { FolderMark } from "./folder-mark";
import { signOut, useCanCreateFolders } from "./folder-rail";
import { requestUpload } from "./upload-dialog";
import { paletteDocuments } from "./palette-search";

export type Page = "root" | "appearance";

export type PaletteItem = PaletteSearchItem & {
  id: string;
  icon: ReactNode;
  trailing?: ReactNode;
  shortcut?: string | undefined;
  checked?: boolean;
} & ({ submenu: "appearance"; run?: never } | { submenu?: never; run: () => void });

type PaletteGroup = { id: string; label: string; items: PaletteItem[] };

const ICON = "size-4";

export function usePaletteGroups(
  page: Page,
  query: string,
  onNewFolder: () => void,
  onToggleSidebar: () => void,
) {
  const navigate = useNavigate();
  const { theme, setTheme } = useTheme();
  const { folders, folder: currentFolder, openFolder, openShared } = useDrive();
  const canCreateFolders = useCanCreateFolders();
  const shared = useSharedWithMe();
  const queries = useMemo(
    () => folders.map((folder) => documentsQuery(folder.id, "active")),
    [folders],
  );
  const { byFolder, loadingDocuments } = useQueries({
    queries,
    combine: (results) => ({
      byFolder: results.map((result) => result.data ?? []),
      loadingDocuments: results.some((result) => result.isPending),
    }),
  });
  const paths = useMemo(
    () =>
      new Map(
        folders.map((folder) => [
          folder.id,
          folderPath(folders, folder).map(folderLabel).join(" › "),
        ]),
      ),
    [folders],
  );

  const matches = useMemo(() => {
    if (page !== "root") return [];
    const sources = folders.map((folder, index) => ({
      folder,
      path: paths.get(folder.id)!,
      documents: byFolder[index] ?? [],
    }));
    return paletteDocuments(sources, shared.listed, currentFolder, query);
  }, [page, folders, paths, byFolder, shared.listed, currentFolder, query]);

  if (page === "appearance") {
    const options = [
      {
        id: "system",
        title: "System",
        icon: <MonitorIcon className={ICON} />,
      },
      { id: "light", title: "Light", icon: <SunIcon className={ICON} /> },
      { id: "dark", title: "Dark", icon: <MoonIcon className={ICON} /> },
    ];
    const items = rankMatches(options, query).map((option) => ({
      id: `appearance:${option.id}`,
      icon: option.icon,
      title: option.title,
      checked: (theme ?? "system") === option.id,
      run: () => setTheme(option.id),
    }));
    const groups: PaletteGroup[] = items.length
      ? [{ id: "appearance", label: "Change appearance", items }]
      : [];
    return { groups, loadingDocuments };
  }

  const searching = Boolean(query.trim());
  const documents = matches.map(({ artifact, folderSlug, title, description }): PaletteItem => {
    const Icon = KIND_META[documentKind(artifact)].icon;
    return {
      id: `document:${artifact.id}`,
      icon: <Icon className={ICON} />,
      title,
      description,
      trailing: formatListDate(artifact.updatedAt),
      run: () =>
        void navigate({
          to: "/$folderSlug/a/$slug",
          params: { folderSlug, slug: artifact.slug },
        }),
    };
  });

  const actions: PaletteItem[] = [
    {
      id: "upload",
      icon: <UploadIcon className={ICON} />,
      title: "Upload",
      keywords: "new document file folder add",
      shortcut: shortcutLabel("document.upload"),
      run: requestUpload,
    },
    ...(canCreateFolders
      ? [
          {
            id: "new-folder",
            icon: <PlusIcon className={ICON} />,
            title: "New folder",
            keywords: "create folder workspace",
            run: onNewFolder,
          },
        ]
      : []),
    {
      id: "shared-with-me",
      icon: <UsersIcon className={ICON} />,
      title: "Shared with me",
      keywords: "shares others people go to",
      run: openShared,
    },
    {
      id: "sidebar",
      icon: <PaneIcon side="left" open className={ICON} />,
      title: "Show or hide the list",
      keywords: "sidebar full width",
      shortcut: shortcutLabel("sidebar.toggle"),
      run: onToggleSidebar,
    },
    {
      id: "appearance",
      icon: <SunMoonIcon className={ICON} />,
      title: "Change appearance",
      keywords: "dark light system mode theme",
      submenu: "appearance",
    },
    {
      id: "settings",
      icon: <SettingsIcon className={ICON} />,
      title: "Settings",
      keywords: "preferences members invite api keys agents",
      run: () => void navigate({ to: "/settings/$pane", params: { pane: "drive" } }),
    },
    {
      id: "sign-out",
      icon: <LogOutIcon className={ICON} />,
      title: "Sign out of Otter",
      keywords: "log out",
      run: signOut,
    },
  ];

  const drives = folders.filter((folder) => !folder.parentId);
  const shownFolders = searching ? folders : drives.length > 1 ? drives : [];
  const folderItems: PaletteItem[] = shownFolders.map((folder) => {
    const index = drives.indexOf(folder);
    const parent = folder.parentId && paths.get(folder.parentId);
    return {
      id: `folder:${folder.id}`,
      icon: folder.parentId ? (
        <FolderIcon className={ICON} />
      ) : (
        <FolderMark folder={folder} className="size-4 text-[7px]" />
      ),
      title: folderLabel(folder),
      ...(parent ? { description: parent } : {}),
      keywords: `switch folder drive go to ${folder.kind === "shared" ? "shared drive" : ""}`,
      shortcut:
        index >= 0 && index < 9
          ? shortcutLabel(`folder.jump.${index + 1}` as KeybindingCommand)
          : undefined,
      checked: folder.id === currentFolder?.id,
      run: () => openFolder(folder),
    };
  });

  const groups: PaletteGroup[] = [
    {
      id: searching ? "documents" : "recent",
      label: searching ? "Documents" : "Recently updated",
      items: documents,
    },
    { id: "actions", label: "Actions", items: rankMatches(actions, query) },
    {
      id: "folders",
      label: searching ? "Folders" : "Drives",
      items: rankMatches(folderItems, query),
    },
  ];
  return { groups: groups.filter((group) => group.items.length > 0), loadingDocuments };
}
