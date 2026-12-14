import { useState } from "react";
import { PLACE } from "@otter/otter-web/extension-kit/place-menu";
import { Dialog } from "@otter/ui/components/dialog";
import { Text } from "@otter/ui/components/text";
import { inNewWindow } from "@otter/otter-web/extension-kit/new-window-click";
import {
  AppWindowIcon,
  EllipsisIcon,
  MailOpenIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "lucide-react";
import { useEmptyFolder, useMarkLabelRead } from "../../client/hooks.ts";
import { sidebarRowClassName, SidebarRow } from "@otter/ui/components/sidebar";
import { badgeProps, type BadgeStyle } from "@otter/otter-web/extension-kit/shell/sidebar-layout";
import { CustomizeSidebarDialog } from "@otter/otter-web/extension-kit/shell/customize-sidebar";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@otter/ui/components/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import {
  SYSTEM_ORDER,
  folderKeyDown,
  folderMenu,
  type Folder,
  type FolderSelection,
  type FolderSource,
} from "./folders";

export function FolderList({
  mailbox,
  folders,
  badge,
  prefetch,
  selectedLabelId,
  onSelectLabel,
  depth = 0,
}: FolderSelection & {
  mailbox: { source: FolderSource; id: string; name: string };
  folders: Folder[];
  badge: BadgeStyle;
  prefetch?: (id: string) => void;
}) {
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [emptyTarget, setEmptyTarget] = useState<"SPAM" | "TRASH" | null>(null);
  const emptyFolder = useEmptyFolder();
  const markRead = useMarkLabelRead();
  const customize = () => setCustomizeOpen(true);
  return (
    <>
      {folders
        .filter((folder) => folder.visible)
        .map(({ id, name, icon, count }) => {
          const { open, markRead: canMarkRead, empty } = folderMenu(mailbox.source, id);
          return (
            <ContextMenu key={id}>
              <ContextMenuTrigger>
                <SidebarRow
                  icon={icon}
                  title={name}
                  depth={depth}
                  selected={selectedLabelId === id}
                  {...badgeProps(count, badge)}
                  {...PLACE}
                  onPointerEnter={() => prefetch?.(id)}
                  onPointerDown={() => prefetch?.(id)}
                  onKeyDown={(event) => folderKeyDown(event)}
                  onClick={() => onSelectLabel(id)}
                />
              </ContextMenuTrigger>
              <ContextMenuContent>
                {open ? (
                  <>
                    <ContextMenuItem
                      icon={<AppWindowIcon />}
                      onClick={() => inNewWindow(() => onSelectLabel(id))}
                    >
                      Open in New Window
                    </ContextMenuItem>
                    {canMarkRead ? (
                      <ContextMenuItem
                        icon={<MailOpenIcon />}
                        onClick={() => markRead.mutate({ accountId: mailbox.id, labelId: id })}
                      >
                        Mark All as Read
                      </ContextMenuItem>
                    ) : null}
                    <ContextMenuSeparator />
                  </>
                ) : null}
                <ContextMenuItem icon={<SlidersHorizontalIcon />} onClick={customize}>
                  Customize Sidebar…
                </ContextMenuItem>
                {empty ? (
                  <>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      icon={<Trash2Icon />}
                      variant="destructive"
                      onClick={() => setEmptyTarget(empty)}
                    >
                      {empty === "SPAM" ? "Empty Junk…" : "Empty Trash…"}
                    </ContextMenuItem>
                  </>
                ) : null}
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      <MoreFolders
        folders={folders.filter((folder) => !folder.visible)}
        depth={depth}
        onSelect={onSelectLabel}
        onCustomize={customize}
      />
      <CustomizeSidebarDialog
        open={customizeOpen}
        onOpenChange={setCustomizeOpen}
        mailbox={mailbox}
        folders={folders}
        defaultOrder={SYSTEM_ORDER}
      />
      <Dialog
        open={emptyTarget != null}
        onOpenChange={(o) => {
          if (!o) setEmptyTarget(null);
        }}
        title={emptyTarget === "TRASH" ? "Empty Trash" : "Empty Junk"}
        confirmLabel={emptyTarget === "TRASH" ? "Empty Trash" : "Empty Junk"}
        confirmVariant="destructive"
        onConfirm={() => {
          const labelId = emptyTarget;
          setEmptyTarget(null);
          if (labelId && mailbox.source === "account")
            emptyFolder.mutate({ accountId: mailbox.id, labelId });
        }}
      >
        <Text variant="small">
          Permanently delete every message in {emptyTarget === "TRASH" ? "Trash" : "Junk"}? This
          can't be undone.
        </Text>
      </Dialog>
    </>
  );
}

function MoreFolders({
  folders,
  depth,
  onSelect,
  onCustomize,
}: {
  folders: Folder[];
  depth: number;
  onSelect: (id: string) => void;
  onCustomize: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            style={{ paddingLeft: 10 + depth * 16 }}
            className={`${sidebarRowClassName} pr-(--sidebar-row-content-inset) text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground data-popup-open:bg-sidebar-row-hover data-popup-open:text-sidebar-foreground`}
          />
        }
      >
        <EllipsisIcon className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">More</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-48">
        {folders.map((folder) => (
          <DropdownMenuItem
            key={folder.id}
            icon={folder.icon}
            accelerator={folder.count > 0 ? String(folder.count) : undefined}
            onClick={() => onSelect(folder.id)}
          >
            {folder.name}
          </DropdownMenuItem>
        ))}
        {folders.length > 0 ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem icon={<SlidersHorizontalIcon className="size-4" />} onClick={onCustomize}>
          Customize Sidebar…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
