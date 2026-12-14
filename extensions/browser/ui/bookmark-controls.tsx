import { useState } from "react";
import {
  BookmarkIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderPlusIcon,
  PencilIcon,
  PlusIcon,
} from "lucide-react";
import { IconButton } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { SidebarRow, sidebarRowClassName } from "@otter/ui/components/sidebar";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { hostOf } from "@otter/client/web-address";
import {
  BookmarkRemoved,
  bookmarkUrl,
  removeBookmark,
  saveBookmark,
  useBookmarks,
  type Bookmark,
  type BookmarkItem,
} from "./bookmarks";
import { TabDropZone } from "./sidebar-drag";
import { BrowserTabIcon } from "./browser-view";
import { navigateTab, openTab, useBrowser, type BrowserTab } from "./store";

export function newBookmark(tab?: BrowserTab): Bookmark {
  return {
    kind: "page",
    id: crypto.randomUUID(),
    title: tab?.title ?? "",
    url: tab?.url ?? "",
    favicon: tab?.favicon ?? undefined,
  };
}

export function BookmarkEditor({ item, onClose }: { item: BookmarkItem; onClose: () => void }) {
  const items = useBookmarks();
  const [editing] = useState(() => items.some((other) => other.id === item.id));
  const mode = editing ? "edit" : "add";
  const [title, setTitle] = useState(item.title);
  const [address, setAddress] = useState(item.kind === "page" ? item.url : "");
  const [folder, setFolder] = useState(item.kind === "page" ? (item.folderId ?? "") : "");
  const [error, setError] = useState("");
  const url = bookmarkUrl(address);
  const folders = items.filter((entry) => entry.kind === "folder");
  const save = async (remove = false) => {
    try {
      if (remove) await removeBookmark(item.id);
      else if (item.kind === "folder") await saveBookmark({ ...item, title: title.trim() }, mode);
      else if (url)
        await saveBookmark(
          {
            ...item,
            title,
            url,
            folderId: folder || undefined,
            favicon: hostOf(item.url) === hostOf(url) ? item.favicon : undefined,
          },
          mode,
        );
      onClose();
    } catch (cause) {
      setError(
        cause instanceof BookmarkRemoved
          ? `This ${item.kind === "folder" ? "folder" : "bookmark"} was removed in another window.`
          : "Couldn’t save your bookmarks on this device.",
      );
      throw cause;
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        item.kind === "folder"
          ? editing
            ? "Edit folder"
            : "New folder"
          : editing
            ? "Edit bookmark"
            : "Add bookmark"
      }
      onConfirm={() => save()}
      confirmLabel="Save"
      confirmDisabled={item.kind === "folder" ? !title.trim() : !url}
      destructiveAction={
        editing
          ? {
              label: item.kind === "folder" ? "Remove folder" : "Remove",
              onClick: () => save(true),
            }
          : undefined
      }
    >
      <Field label="Name">
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={item.kind === "folder" ? "Folder name" : url ? hostOf(url) : "Site name"}
        />
      </Field>
      {item.kind === "page" ? (
        <>
          <Field
            label="Address"
            error={address && !url ? "Enter a valid website address." : undefined}
          >
            <Input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="example.com"
              spellCheck={false}
            />
          </Field>
          {folders.length ? (
            <Field label="Folder">
              <Select
                items={[
                  { value: "", label: "Bookmarks" },
                  ...folders.map((f) => ({ value: f.id, label: f.title })),
                ]}
                value={folder}
                onValueChange={(value) => setFolder(value ?? "")}
              >
                <SelectTrigger aria-label="Folder" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">Bookmarks</SelectItem>
                  {folders.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
        </>
      ) : editing ? (
        <p className="text-muted-foreground">Removing the folder keeps its bookmarks.</p>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </Dialog>
  );
}

export function BookmarkButton({ tab }: { tab: BrowserTab }) {
  const url = bookmarkUrl(tab.url);
  const existing = useBookmarks((items) =>
    items.find((item) => item.kind === "page" && item.url === url),
  );
  const [editing, setEditing] = useState<BookmarkItem | null>(null);
  if (!url) return null;
  const label = existing ? "Edit bookmark" : "Bookmark this page";
  return (
    <>
      <HintTooltip label={label} side="bottom">
        <IconButton
          label={label}
          className="no-drag shrink-0"
          onClick={() => setEditing(existing ?? newBookmark(tab))}
        >
          <BookmarkIcon className={cn("size-4", existing && "fill-current")} />
        </IconButton>
      </HintTooltip>
      {editing ? <BookmarkEditor item={editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

export function Bookmarks({ active, show }: { active?: BrowserTab; show: (id: string) => void }) {
  const items = useBookmarks();
  const [editing, setEditing] = useState<BookmarkItem | null>(null);
  const [expanded, setExpanded] = useState(new Set<string>());
  const visit = (url: string) => {
    const existing = useBrowser.getState().tabs.find((tab) => !tab.chatId && tab.url === url);
    if (existing) show(existing.id);
    else if (active && !active.url && !active.chatId && !active.pinned) {
      navigateTab(active.id, url);
      show(active.id);
    } else show(openTab(url));
  };
  const edit = (item: BookmarkItem) => (
    <HintTooltip label={item.kind === "folder" ? "Edit folder" : "Edit bookmark"}>
      <IconButton
        label={`Edit ${item.title}`}
        size="icon-xs"
        className="absolute right-1 top-1 size-5 opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100"
        onClick={() => setEditing(item)}
      >
        <PencilIcon className="size-3" />
      </IconButton>
    </HintTooltip>
  );
  const page = (item: Bookmark) => (
    <div key={item.id} className="group/item relative" title={item.title + "\n" + item.url}>
      <SidebarRow
        title={item.title}
        depth={item.folderId ? 1 : 0}
        icon={<BrowserTabIcon tab={item} />}
        selected={active?.url === item.url}
        className="group-hover/item:pr-7 group-focus-within/item:pr-7"
        onClick={() => visit(item.url)}
        onAuxClick={(event) => {
          if (event.button === 1) openTab(item.url, { background: true });
        }}
      />
      {edit(item)}
    </div>
  );
  return (
    <TabDropZone id="bookmarks" className="my-3">
      <div className="flex h-7 items-center gap-1 pl-(--sidebar-row-content-inset) pr-1 text-xs font-medium text-sidebar-muted-foreground">
        <span className="flex-1">Bookmarks</span>
        <HintTooltip label="New folder">
          <IconButton
            size="icon-xs"
            label="New folder"
            onClick={() => setEditing({ kind: "folder", id: crypto.randomUUID(), title: "" })}
          >
            <FolderPlusIcon />
          </IconButton>
        </HintTooltip>
        <HintTooltip label="Add bookmark">
          <IconButton
            size="icon-xs"
            label="Add bookmark"
            onClick={() => setEditing(newBookmark(active))}
          >
            <PlusIcon />
          </IconButton>
        </HintTooltip>
      </div>
      {items.map((item) => {
        if (item.kind === "page") return item.folderId ? null : page(item);
        const open = expanded.has(item.id);
        const children = items.filter(
          (other): other is Bookmark => other.kind === "page" && other.folderId === item.id,
        );
        return (
          <TabDropZone key={item.id} id={`folder:${item.id}`}>
            <div className="group/item relative">
              <button
                type="button"
                title={item.title}
                aria-expanded={open}
                className={cn(
                  sidebarRowClassName,
                  "px-(--sidebar-row-content-inset) text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
                onClick={() => {
                  const next = new Set(expanded);
                  if (open) next.delete(item.id);
                  else next.add(item.id);
                  setExpanded(next);
                }}
              >
                <FolderIcon className="size-4 shrink-0 fill-current stroke-none" />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                {open ? (
                  <ChevronDownIcon className="size-3.5 group-hover/item:invisible group-has-[:focus-visible]/item:invisible" />
                ) : (
                  <ChevronRightIcon className="size-3.5 group-hover/item:invisible group-has-[:focus-visible]/item:invisible" />
                )}
              </button>
              {edit(item)}
            </div>
            {open ? (
              children.length ? (
                children.map(page)
              ) : (
                <SidebarRow
                  title="Add bookmark"
                  depth={1}
                  icon={<PlusIcon />}
                  onClick={() => setEditing({ ...newBookmark(active), folderId: item.id })}
                />
              )
            ) : null}
          </TabDropZone>
        );
      })}
      {editing ? <BookmarkEditor item={editing} onClose={() => setEditing(null)} /> : null}
    </TabDropZone>
  );
}
