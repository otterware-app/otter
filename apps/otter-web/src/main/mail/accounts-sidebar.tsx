import { useState, type ComponentProps, type ReactNode } from "react";
import { PLACE } from "../place-menu";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { Text } from "@otter/ui/components/text";
import { inNewWindow } from "../new-window-click";
import { toast } from "@otter/ui/components/toast";
import { actedFrom } from "@otter/client/mail/archive";
import {
  ArchiveIcon,
  InboxIcon,
  MailsIcon,
  StarIcon,
  FlagIcon,
  SendIcon,
  FileIcon,
  BookmarkIcon,
  ArchiveXIcon,
  Trash2Icon,
  ClockIcon,
  EllipsisIcon,
  SquarePenIcon,
  PlusIcon,
  ChevronDownIcon,
  TagIcon,
  FolderIcon,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  messagesQuery,
  useLabels,
  useCreateLabel,
  useUpdateLabel,
  useDeleteLabel,
  useModifyThread,
  useEmptyFolder,
  useMarkLabelRead,
  useCombinedCounts,
} from "@otter/client/mail/hooks";
import {
  CUSTOM_MAILBOX_FOLDERS,
  customFolderRules,
  type CustomMember,
} from "@otter/client/mail/custom-mailboxes";
import type { MailLabel } from "@otter/client/mail/types";
import {
  ALL_MAIL_LABEL_ID,
  ARCHIVE_LABEL_ID,
  SNOOZED_LABEL_ID,
} from "@otter/client/mail/label-names";
import { buildLabelTree, type LabelTreeNode } from "@otter/client/mail/label-tree";
import {
  isMoveSourceLabel,
  isThreadDrag,
  readThreadDrag,
  type ThreadDragPayload,
} from "./thread-drag";
import { beginUndoGroup } from "@otter/client/mail/undo";
import { labelMoveName } from "../keybindings/commands";
import { renameLabelKeybindings, useKeybindingsState } from "../keybindings/store";
import { formatShortcut, parseShortcut } from "../keybindings/keys";
import { LabelShortcutDialog } from "../settings/keybindings-pane";
import {
  sidebarRowClassName,
  SidebarSection,
  SidebarSectionAction,
  SidebarRow,
} from "@otter/ui/components/sidebar";
import { capabilitiesOf, useCapabilities } from "@otter/client/mail/capabilities";
import {
  arrangeFolders,
  badgeProps,
  foldersOf,
  useSidebarLayout,
  visibilityOf,
} from "./sidebar-layout";
import { CustomizeSidebarDialog, type SidebarFolder } from "./customize-sidebar";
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

const LABEL_DRAG_MIME = "application/x-gmail-label";

type LabelDragPayload = { mailboxId: string; id: string; name: string };

const GMAIL_LABEL_COLORS: { backgroundColor: string; textColor: string }[] = [
  { backgroundColor: "#fb4c2f", textColor: "#ffffff" },
  { backgroundColor: "#cc3a21", textColor: "#ffffff" },
  { backgroundColor: "#efa093", textColor: "#000000" },
  { backgroundColor: "#ff7537", textColor: "#ffffff" },
  { backgroundColor: "#ffad47", textColor: "#000000" },
  { backgroundColor: "#ffd6a2", textColor: "#000000" },
  { backgroundColor: "#fad165", textColor: "#000000" },
  { backgroundColor: "#fcda83", textColor: "#000000" },
  { backgroundColor: "#16a766", textColor: "#ffffff" },
  { backgroundColor: "#149e60", textColor: "#ffffff" },
  { backgroundColor: "#43d692", textColor: "#000000" },
  { backgroundColor: "#89d3b2", textColor: "#000000" },
  { backgroundColor: "#4a86e8", textColor: "#ffffff" },
  { backgroundColor: "#3c78d8", textColor: "#ffffff" },
  { backgroundColor: "#285bac", textColor: "#ffffff" },
  { backgroundColor: "#a4c2f4", textColor: "#000000" },
  { backgroundColor: "#a479e2", textColor: "#ffffff" },
  { backgroundColor: "#8e63ce", textColor: "#ffffff" },
  { backgroundColor: "#b99aff", textColor: "#000000" },
  { backgroundColor: "#f691b3", textColor: "#000000" },
  { backgroundColor: "#e07798", textColor: "#ffffff" },
  { backgroundColor: "#666666", textColor: "#ffffff" },
  { backgroundColor: "#999999", textColor: "#ffffff" },
  { backgroundColor: "#cccccc", textColor: "#000000" },
];

const SIDEBAR_SYSTEM_ORDER = [
  "INBOX",
  "STARRED",
  SNOOZED_LABEL_ID,
  "SENT",
  "DRAFT",
  "IMPORTANT",
  ALL_MAIL_LABEL_ID,
  ARCHIVE_LABEL_ID,
  "SPAM",
  "TRASH",
];

const SYSTEM_LABEL_MAP: Record<string, { name: string; icon: ReactNode }> = {
  INBOX: { name: "Inbox", icon: <InboxIcon className="size-4" /> },
  STARRED: { name: "Starred", icon: <StarIcon className="size-4" /> },
  SENT: { name: "Sent", icon: <SendIcon className="size-4" /> },
  DRAFT: { name: "Drafts", icon: <FileIcon className="size-4" /> },
  IMPORTANT: { name: "Important", icon: <BookmarkIcon className="size-4" /> },
  [ALL_MAIL_LABEL_ID]: { name: "All Mail", icon: <MailsIcon className="size-4" /> },
  [ARCHIVE_LABEL_ID]: { name: "Archive", icon: <ArchiveIcon className="size-4" /> },
  [SNOOZED_LABEL_ID]: { name: "Snoozed", icon: <ClockIcon className="size-4" /> },
  SPAM: { name: "Junk", icon: <ArchiveXIcon className="size-4" /> },
  TRASH: { name: "Trash", icon: <Trash2Icon className="size-4" /> },
};

const FLAGGED = { name: "Flagged", icon: <FlagIcon className="size-4" /> };

function MoreFolders({
  folders,
  depth,
  onSelect,
  onCustomize,
}: {
  folders: (SidebarFolder & { count: number })[];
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
        <DropdownMenuItem icon={<SquarePenIcon className="size-4" />} onClick={onCustomize}>
          Customize Sidebar…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function labelIcon(label?: MailLabel): ReactNode {
  if (label?.id.startsWith("folder:")) return <FolderIcon className="size-4" />;
  const color = label?.color?.backgroundColor;
  if (color) {
    return <TagIcon className="size-4 fill-current" style={{ color }} />;
  }
  return <TagIcon className="size-4" />;
}

type LabelActions = {
  mailboxId: string;
  noun: string;
  onRename: (label: MailLabel) => void;
  onRecolor?: (label: MailLabel) => void;
  onDelete: (label: MailLabel) => void;
  onMove: (source: LabelDragPayload, targetParentName: string | null) => void;
  onDropThreads: (payload: ThreadDragPayload, label: MailLabel, keep: boolean) => void;
  onEditShortcut: (label: MailLabel) => void;
  onMarkRead: (labelId: string) => void;
  shortcutFor: (label: MailLabel) => string | undefined;
};

function LabelNode({
  node,
  depth,
  selectedLabelId,
  onSelectLabel,
  actions,
}: {
  node: LabelTreeNode;
  depth: number;
  selectedLabelId: string;
  onSelectLabel: (labelId: string) => void;
  actions: LabelActions;
}): ReactNode {
  const [open, setOpen] = useState(true);
  const [dropActive, setDropActive] = useState(false);
  const badgeStyle = useSidebarLayout().badge;
  const { label, children } = node;
  const unread = label?.unread && label.unread > 0 ? label.unread : 0;
  const hasChildren = children.length > 0;

  // Drag to nest: rows are both sources and targets. Drop payloads aren't
  // readable during dragover, so self/descendant checks happen on drop.
  // Conversations dragged from the list drop here too: moved to the label,
  // or only labelled with ⌥ held (Finder's copy modifier).
  const dragProps: ComponentProps<"button"> | undefined = label
    ? {
        draggable: !label.id.startsWith("category:"),
        onDragStart: (e) => {
          e.dataTransfer.setData(
            LABEL_DRAG_MIME,
            JSON.stringify({
              mailboxId: actions.mailboxId,
              id: label.id,
              name: label.name,
            } satisfies LabelDragPayload),
          );
          e.dataTransfer.effectAllowed = "move";
        },
        onDragOver: (e) => {
          if (isThreadDrag(e.dataTransfer)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
            setDropActive(true);
            return;
          }
          if (!e.dataTransfer.types.includes(LABEL_DRAG_MIME)) return;
          if (label.id.startsWith("category:")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          setDropActive(true);
        },
        onDragLeave: () => setDropActive(false),
        onDrop: (e) => {
          setDropActive(false);
          const threads = readThreadDrag(e.dataTransfer);
          if (threads) {
            e.preventDefault();
            actions.onDropThreads(threads, label, e.altKey);
            return;
          }
          const raw = e.dataTransfer.getData(LABEL_DRAG_MIME);
          if (!raw || label.id.startsWith("category:")) return;
          e.preventDefault();
          actions.onMove(JSON.parse(raw) as LabelDragPayload, label.name);
        },
      }
    : undefined;

  const row = (
    <SidebarRow
      icon={
        hasChildren ? (
          <span
            role="button"
            tabIndex={-1}
            aria-label={open ? `Collapse ${node.segment}` : `Expand ${node.segment}`}
            className="flex items-center"
            onClick={(e) => {
              e.stopPropagation();
              setOpen((o) => !o);
            }}
          >
            <ChevronDownIcon
              className={["size-4 transition-transform", open ? "" : "-rotate-90"].join(" ")}
            />
          </span>
        ) : (
          labelIcon(label)
        )
      }
      title={node.segment}
      depth={depth}
      selected={label ? selectedLabelId === label.id : false}
      {...badgeProps(unread, badgeStyle)}
      {...(label ? PLACE : {})}
      {...dragProps}
      dropActive={dropActive}
      onClick={
        label
          ? () => {
              console.log("[AccountsSidebar:selectLabel]", { labelId: label.id });
              onSelectLabel(label.id);
            }
          : () => setOpen((o) => !o)
      }
    />
  );

  return (
    <>
      {label ? (
        <ContextMenu>
          <ContextMenuTrigger>{row}</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem onClick={() => inNewWindow(() => onSelectLabel(label.id))}>
              Open in New Window
            </ContextMenuItem>
            <ContextMenuItem onClick={() => actions.onMarkRead(label.id)}>
              Mark All as Read
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => actions.onRename(label)}>Rename…</ContextMenuItem>
            {actions.onRecolor && !label.id.startsWith("folder:") ? (
              <ContextMenuItem onClick={() => actions.onRecolor?.(label)}>
                Change color…
              </ContextMenuItem>
            ) : null}
            <ContextMenuItem
              accelerator={actions.shortcutFor(label)}
              onClick={() => actions.onEditShortcut(label)}
            >
              Keyboard shortcut…
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onClick={() => actions.onDelete(label)}>
              Delete {label.id.startsWith("folder:") ? "folder" : actions.noun}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        row
      )}
      {open
        ? children.map((child) => (
            <LabelNode
              key={child.key}
              node={child}
              depth={depth + 1}
              selectedLabelId={selectedLabelId}
              onSelectLabel={onSelectLabel}
              actions={actions}
            />
          ))
        : null}
    </>
  );
}

/** A custom mailbox's folders: each one's mail from every mailbox that feeds it. */
export function CustomMailboxFolders({
  id,
  name,
  members,
  selectedLabelId,
  onSelectLabel,
  depth = 0,
}: {
  id: string;
  name: string;
  members: CustomMember[];
  selectedLabelId: string;
  onSelectLabel: (labelId: string) => void;
  depth?: number;
}) {
  const layout = useSidebarLayout();
  const own = foldersOf(layout, id);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const ids = arrangeFolders(SIDEBAR_SYSTEM_ORDER, own.order).filter((folder) =>
    (CUSTOM_MAILBOX_FOLDERS as readonly string[]).includes(folder),
  );
  const counts = useCombinedCounts(ids.map((id) => customFolderRules(members, id)));
  const flagged = members.length > 0 && members.every((m) => !capabilitiesOf(m.account).stars);
  const folders = ids.map((folder, i) => {
    const meta = folder === "STARRED" && flagged ? FLAGGED : SYSTEM_LABEL_MAP[folder]!;
    const count = (folder === "DRAFT" ? counts[i]?.total : counts[i]?.unread) ?? 0;
    const visibility = visibilityOf(own, folder);
    const visible =
      selectedLabelId === folder ||
      visibility === "always" ||
      (visibility === "badged" && count > 0);
    return { id: folder, ...meta, count, visible };
  });
  return (
    <>
      {folders
        .filter((folder) => folder.visible)
        .map(({ id, name, icon, count }) => (
          <ContextMenu key={id}>
            <ContextMenuTrigger>
              <SidebarRow
                icon={icon}
                title={name}
                depth={depth}
                selected={selectedLabelId === id}
                {...badgeProps(count, layout.badge)}
                {...PLACE}
                onClick={() => onSelectLabel(id)}
              />
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem onClick={() => setCustomizeOpen(true)}>
                Customize Sidebar…
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        ))}
      <MoreFolders
        folders={folders.filter((folder) => !folder.visible)}
        depth={depth}
        onSelect={onSelectLabel}
        onCustomize={() => setCustomizeOpen(true)}
      />
      <CustomizeSidebarDialog
        open={customizeOpen}
        onOpenChange={setCustomizeOpen}
        mailbox={{ id, name }}
        folders={folders}
        defaultOrder={SIDEBAR_SYSTEM_ORDER}
      />
    </>
  );
}

export function MailboxFolders({
  mailboxId,
  alias,
  name,
  selectedLabelId,
  onSelectLabel,
  depth = 0,
}: {
  mailboxId: string;
  alias?: string;
  /** Its name in the sidebar. */
  name: string;
  selectedLabelId: string;
  onSelectLabel: (labelId: string) => void;
  depth?: number;
}) {
  const qc = useQueryClient();
  const prefetchFolder = (labelId: string) => {
    void qc.prefetchInfiniteQuery(messagesQuery(mailboxId, labelId, alias));
  };
  const labelsQuery = useLabels(mailboxId, alias);
  const capabilities = useCapabilities(mailboxId);
  const labelNoun = capabilities.foldersAndCategories
    ? "Category"
    : capabilities.multipleLabels
      ? "Label"
      : "Folder";
  const createLabel = useCreateLabel();

  const [createLabelOpen, setCreateLabelOpen] = useState(false);
  const [newLabelName, setNewLabelName] = useState("");
  const updateLabel = useUpdateLabel();
  const deleteLabelMutation = useDeleteLabel();
  const [renameTarget, setRenameTarget] = useState<MailLabel | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [colorTarget, setColorTarget] = useState<MailLabel | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MailLabel | null>(null);
  const [rootDropActive, setRootDropActive] = useState(false);
  const [shortcutTarget, setShortcutTarget] = useState<string | null>(null);
  const [emptyTarget, setEmptyTarget] = useState<"SPAM" | "TRASH" | null>(null);
  const emptyFolder = useEmptyFolder();
  const markLabelRead = useMarkLabelRead();
  const modifyThread = useModifyThread();
  const { rules: keybindingRules } = useKeybindingsState();

  const labels: MailLabel[] = labelsQuery.data ?? [];
  const layout = useSidebarLayout();
  const own = foldersOf(layout, alias ?? mailboxId);
  const [customizeOpen, setCustomizeOpen] = useState(false);

  // All Mail isn't a Gmail label (archived mail just lacks INBOX), so it's
  // listed without one — and, like Gmail, without an unread badge. Where the
  // Archive is a folder of its own (Outlook, IMAP), archived mail is there and
  // All Mail isn't a place; an IMAP server's Archive may be made on first use.
  const shown = (id: string) =>
    (id !== "IMPORTANT" || capabilities.categories) &&
    id !== (capabilities.archiveFolder ? ALL_MAIL_LABEL_ID : ARCHIVE_LABEL_ID);
  // Until labels load, every folder the mailbox can have; then only those it has (All Mail and
  // Archive are places, not labels).
  const folders = arrangeFolders(SIDEBAR_SYSTEM_ORDER, own.order)
    .filter(shown)
    .flatMap((id) => {
      const meta = id === "STARRED" && !capabilities.stars ? FLAGGED : SYSTEM_LABEL_MAP[id];
      const label = labels.find((l) => l.id === id);
      if (!meta) return [];
      if (labels.length > 0 && !label && id !== ALL_MAIL_LABEL_ID && id !== ARCHIVE_LABEL_ID) {
        return [];
      }
      const count = (id === "DRAFT" ? label?.total : label?.unread) ?? 0;
      const visibility = visibilityOf(own, id);
      const visible =
        selectedLabelId === id || visibility === "always" || (visibility === "badged" && count > 0);
      return [{ id, ...meta, count, visible }];
    });
  const userLabels = labels.filter((l) => l.type === "user");
  const labelSections = alias
    ? []
    : capabilities.foldersAndCategories
      ? [
          {
            title: "Folders",
            labels: userLabels.filter((l) => l.id.startsWith("folder:")),
            create: false,
          },
          {
            title: "Categories",
            labels: userLabels.filter((l) => !l.id.startsWith("folder:")),
            create: true,
          },
        ]
      : [{ title: `${labelNoun}s`, labels: userLabels, create: true }];

  const handleCreateLabel = async () => {
    const name = newLabelName.trim();
    if (!name || !mailboxId) return;
    console.log("[AccountsSidebar:createLabel]", { name });
    try {
      await createLabel.mutateAsync({ accountId: mailboxId, name });
      toast.success(`${labelNoun} "${name}" created`);
      setCreateLabelOpen(false);
      setNewLabelName("");
    } catch {
      toast.error("Failed to create label");
    }
  };

  const handleMoveLabel = (source: LabelDragPayload, targetParentName: string | null) => {
    if (!mailboxId || source.id.startsWith("category:")) return;
    // With every mailbox in the sidebar, a label can be dropped among another mailbox's.
    if (source.mailboxId !== mailboxId) {
      toast.error("That label belongs to another mailbox");
      return;
    }
    if (
      targetParentName &&
      (targetParentName === source.name || targetParentName.startsWith(`${source.name}/`))
    ) {
      toast.error("Can't nest a label inside itself");
      return;
    }
    const segment = source.name.split("/").pop() ?? source.name;
    const newName = targetParentName ? `${targetParentName}/${segment}` : segment;
    if (newName === source.name) return;
    console.log("[AccountsSidebar:moveLabel]", { from: source.name, to: newName });
    updateLabel
      .mutateAsync({ accountId: mailboxId, labelId: source.id, name: newName })
      .then(() => renameLabelKeybindings(source.name, newName))
      .catch(() => toast.error("Could not move the label"));
  };

  const handleRenameConfirm = () => {
    const name = renameValue.trim();
    const target = renameTarget;
    setRenameTarget(null);
    if (!target || !name || !mailboxId || name === target.name) return;
    console.log("[AccountsSidebar:renameLabel]", { from: target.name, to: name });
    updateLabel
      .mutateAsync({ accountId: mailboxId, labelId: target.id, name })
      .then(() => renameLabelKeybindings(target.name, name))
      .catch(() => toast.error("Could not rename the label"));
  };

  const handlePickColor = (color: { backgroundColor: string; textColor: string }) => {
    const target = colorTarget;
    setColorTarget(null);
    if (!target || !mailboxId) return;
    console.log("[AccountsSidebar:recolorLabel]", {
      label: target.name,
      color: color.backgroundColor,
    });
    updateLabel
      .mutateAsync({ accountId: mailboxId, labelId: target.id, color })
      .catch(() => toast.error("Could not change the color"));
  };

  const handleDeleteConfirm = () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target || !mailboxId) return;
    if (selectedLabelId === target.id) onSelectLabel("INBOX");
    console.log("[AccountsSidebar:deleteLabel]", { label: target.name });
    deleteLabelMutation
      .mutateAsync({ accountId: mailboxId, labelId: target.id })
      .catch(() => toast.error("Could not delete the label"));
  };

  // Labels here belong to the open account, so only its conversations can
  // take them (a search may list other accounts' mail too).
  const handleDropThreads = (payload: ThreadDragPayload, label: MailLabel, keep: boolean) => {
    const threads = payload.threads.filter((t) => t.accountId === mailboxId);
    if (threads.length === 0) {
      toast.error("Those conversations belong to another account");
      return;
    }
    const removeId =
      !label.id.startsWith("category:") &&
      (!keep || !capabilities.multipleLabels || label.id.startsWith("folder:")) &&
      payload.fromLabelId &&
      isMoveSourceLabel(payload.fromLabelId, label.id, capabilities.foldersAndCategories)
        ? payload.fromLabelId
        : null;
    console.log("[AccountsSidebar:dropThreads]", {
      label: label.name,
      count: threads.length,
      from: removeId,
    });
    beginUndoGroup(threads.length);
    for (const t of threads) {
      void modifyThread.mutateAsync({
        accountId: t.accountId,
        threadId: t.threadId,
        addLabelIds: [label.id],
        removeLabelIds: removeId ? [removeId] : undefined,
        from: actedFrom(payload.fromLabelId ? [payload.fromLabelId] : []),
      });
    }
  };

  const labelActions: LabelActions = {
    mailboxId,
    noun: labelNoun.toLowerCase(),
    onRename: (label) => {
      setRenameValue(label.name);
      setRenameTarget(label);
    },
    onRecolor: capabilities.labelColors ? (label) => setColorTarget(label) : undefined,
    onDelete: (label) => setDeleteTarget(label),
    onMove: handleMoveLabel,
    onDropThreads: handleDropThreads,
    onEditShortcut: (label) => setShortcutTarget(label.name),
    onMarkRead: (labelId) => markLabelRead.mutate({ accountId: mailboxId, labelId }),
    shortcutFor: (label) => {
      const rule = keybindingRules.find((r) => labelMoveName(r.command) === label.name);
      const shortcut = rule ? parseShortcut(rule.key) : null;
      return shortcut ? formatShortcut(shortcut) : undefined;
    },
  };

  const withMenu = (row: ReactNode, labelId: string) => (
    <ContextMenu>
      <ContextMenuTrigger>{row}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => inNewWindow(() => onSelectLabel(labelId))}>
          Open in New Window
        </ContextMenuItem>
        {/* An alias mailbox shows part of the account's folder; marking it would take the rest too. */}
        {labelId !== "DRAFT" && labelId !== ALL_MAIL_LABEL_ID && !alias ? (
          <ContextMenuItem onClick={() => labelActions.onMarkRead(labelId)}>
            Mark All as Read
          </ContextMenuItem>
        ) : null}
        {/* Emptying the account's Junk or Trash takes every alias mailbox's with it. */}
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => setCustomizeOpen(true)}>Customize Sidebar…</ContextMenuItem>
        {(labelId === "SPAM" || labelId === "TRASH") && !alias ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onClick={() => setEmptyTarget(labelId)}>
              {labelId === "SPAM" ? "Empty Junk…" : "Empty Trash…"}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
  return (
    <>
      {folders
        .filter((folder) => folder.visible)
        .map(({ id, name, icon, count }) => (
          <div key={id}>
            {withMenu(
              <SidebarRow
                icon={icon}
                title={name}
                depth={depth}
                selected={selectedLabelId === id}
                {...badgeProps(count, layout.badge)}
                {...PLACE}
                onPointerEnter={() => prefetchFolder(id)}
                onPointerDown={() => prefetchFolder(id)}
                onClick={() => {
                  console.log("[AccountsSidebar:selectLabel]", { labelId: id });
                  onSelectLabel(id);
                }}
              />,
              id,
            )}
          </div>
        ))}
      <MoreFolders
        folders={folders.filter((folder) => !folder.visible)}
        depth={depth}
        onSelect={onSelectLabel}
        onCustomize={() => setCustomizeOpen(true)}
      />

      {labelSections.map((section) =>
        section.labels.length === 0 ? (
          section.create ? (
            <SidebarRow
              key={section.title}
              icon={<PlusIcon className="size-4" />}
              title={`New ${labelNoun.toLowerCase()}`}
              depth={depth}
              onClick={() => setCreateLabelOpen(true)}
            />
          ) : null
        ) : (
          <SidebarSection
            key={section.title}
            title={section.title}
            depth={depth}
            action={
              section.create ? (
                <SidebarSectionAction
                  label={`Add ${labelNoun.toLowerCase()}`}
                  onClick={() => setCreateLabelOpen(true)}
                />
              ) : undefined
            }
            dropZone={
              section.title === "Categories"
                ? undefined
                : {
                    active: rootDropActive,
                    onDragOver: (e) => {
                      if (!e.dataTransfer.types.includes(LABEL_DRAG_MIME)) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      setRootDropActive(true);
                    },
                    onDragLeave: () => setRootDropActive(false),
                    onDrop: (e) => {
                      setRootDropActive(false);
                      const raw = e.dataTransfer.getData(LABEL_DRAG_MIME);
                      if (!raw) return;
                      e.preventDefault();
                      handleMoveLabel(JSON.parse(raw) as LabelDragPayload, null);
                    },
                  }
            }
          >
            {(section.title === "Categories"
              ? section.labels
                  .toSorted((a, b) => a.name.localeCompare(b.name))
                  .map((label) => ({
                    key: label.id,
                    segment: label.name,
                    label,
                    children: [],
                  }))
              : buildLabelTree(section.labels)
            ).map((node) => (
              <LabelNode
                key={node.key}
                node={node}
                depth={depth}
                selectedLabelId={selectedLabelId}
                onSelectLabel={onSelectLabel}
                actions={labelActions}
              />
            ))}
          </SidebarSection>
        ),
      )}

      <Dialog
        open={createLabelOpen}
        onOpenChange={setCreateLabelOpen}
        title={`New ${labelNoun}`}
        confirmLabel="Create"
        confirmVariant="primary"
        confirmDisabled={!newLabelName.trim() || createLabel.isPending}
        onConfirm={handleCreateLabel}
      >
        <Field label="Name" orientation="vertical">
          <Input
            value={newLabelName}
            onChange={(e) => setNewLabelName(e.target.value)}
            placeholder="e.g. 04 Follow-up"
            autoFocus
          />
        </Field>
      </Dialog>

      <Dialog
        open={renameTarget != null}
        onOpenChange={(o) => {
          if (!o) setRenameTarget(null);
        }}
        title={`Rename ${renameTarget?.id.startsWith("folder:") ? "Folder" : labelNoun}`}
        confirmLabel="Rename"
        confirmVariant="primary"
        confirmDisabled={!renameValue.trim()}
        onConfirm={handleRenameConfirm}
      >
        <Field label="Name" orientation="vertical">
          <Input
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            placeholder="e.g. 90 Ops/alerts"
            autoFocus
          />
        </Field>
        <Text variant="mini" color="tertiary">
          Use / to nest, e.g. "90 Ops/alerts". Nested labels move along.
        </Text>
      </Dialog>

      <Dialog
        open={colorTarget != null}
        onOpenChange={(o) => {
          if (!o) setColorTarget(null);
        }}
        title={colorTarget ? `Color for "${colorTarget.name.split("/").pop()}"` : "Label Color"}
      >
        <div className="grid grid-cols-8 gap-2 py-1">
          {GMAIL_LABEL_COLORS.map((color) => (
            <button
              key={color.backgroundColor}
              type="button"
              aria-label={`Use ${color.backgroundColor}`}
              onClick={() => handlePickColor(color)}
              className={[
                "size-6 rounded-full",
                colorTarget?.color?.backgroundColor === color.backgroundColor
                  ? "ring-2 ring-accent ring-offset-1"
                  : "hover:ring-2 hover:ring-input",
              ].join(" ")}
              style={{ backgroundColor: color.backgroundColor }}
            />
          ))}
        </div>
      </Dialog>

      <Dialog
        open={deleteTarget != null}
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(null);
        }}
        title={`Delete ${deleteTarget?.id.startsWith("folder:") ? "Folder" : labelNoun}`}
        confirmLabel="Delete"
        confirmVariant="primary"
        onConfirm={handleDeleteConfirm}
      >
        <Text variant="small">
          {deleteTarget?.id.startsWith("folder:")
            ? `Delete "${deleteTarget.name}"? The folder and the mail inside it move to Deleted Items.`
            : capabilities.multipleLabels
              ? `Delete "${deleteTarget?.name}"? It is removed from every message; the messages themselves and any nested labels are kept.`
              : `Delete "${deleteTarget?.name}"? Its mail moves to Archive.`}
        </Text>
      </Dialog>

      <LabelShortcutDialog labelName={shortcutTarget} onClose={() => setShortcutTarget(null)} />

      <CustomizeSidebarDialog
        open={customizeOpen}
        onOpenChange={setCustomizeOpen}
        mailbox={{ id: alias ?? mailboxId, name }}
        folders={folders}
        defaultOrder={SIDEBAR_SYSTEM_ORDER}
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
          if (labelId) emptyFolder.mutate({ accountId: mailboxId, labelId });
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
