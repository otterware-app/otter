import { useState, type ReactNode } from "react";
import { GripVerticalIcon } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@otter/ui/components/dialog";
import {
  arrangeFolders,
  setSidebarLayout,
  useSidebarLayout,
  visibilityOf,
  type BadgeStyle,
  type FolderLayout,
  type FolderVisibility,
} from "./sidebar-layout";
import { Button } from "@otter/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { cn } from "@otter/ui/lib/utils";

export type SidebarFolder = { id: string; name: string; icon: ReactNode };

const VISIBILITY_LABELS: Record<FolderVisibility, string> = {
  always: "Always show",
  badged: "Show when badged",
  never: "Don't show",
};

const BADGE_STYLES: Record<BadgeStyle, ReactNode> = {
  count: (
    <span className="flex items-center gap-2">
      <span className="w-3 text-center text-xs text-muted-foreground tabular-nums">1</span>
      Count
    </span>
  ),
  dot: (
    <span className="flex items-center gap-2">
      <span className="flex w-3 justify-center">
        <span className="size-1.5 rounded-full bg-primary" />
      </span>
      Dot
    </span>
  ),
};

export function CustomizeSidebarDialog({
  open,
  onOpenChange,
  mailbox,
  folders,
  defaultOrder,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The mailbox it was opened from: its tab id and name. */
  mailbox: { id: string; name: string };
  /** This mailbox's folders, in the sidebar's order. */
  folders: SidebarFolder[];
  /** Every folder id, mailboxes' others too, in the default order. */
  defaultOrder: readonly string[];
}) {
  const layout = useSidebarLayout();
  const own = layout.own[mailbox.id];
  // Opened, it edits what the mailbox shows: its own folders, or every mailbox's.
  const [scope, setScope] = useState<"all" | "own">("all");
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setScope(own ? "own" : "all");
  }
  const edited: FolderLayout =
    scope === "own" ? (own ?? { order: layout.order, visibility: layout.visibility }) : layout;
  const save = (next: FolderLayout) =>
    setSidebarLayout(
      scope === "own"
        ? { ...layout, own: { ...layout.own, [mailbox.id]: next } }
        : { ...layout, ...next },
    );
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const endDrag = () => {
    setDragged(null);
    setDrop(null);
  };

  const move = (id: string, target: string, after: boolean) => {
    const order = arrangeFolders(defaultOrder, edited.order).filter((f) => f !== id);
    order.splice(order.indexOf(target) + (after ? 1 : 0), 0, id);
    save({ ...edited, order });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton>
        <DialogHeader>
          <DialogTitle>Customize sidebar</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-5 overflow-y-auto px-6 pb-6">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border px-4 py-3">
            <span className="text-sm font-medium">Badge style</span>
            <Select
              value={layout.badge}
              items={BADGE_STYLES}
              onValueChange={(badge) => {
                if (badge) setSidebarLayout({ ...layout, badge });
              }}
            >
              <SelectTrigger variant="pill" aria-label="Badge style">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {(["count", "dot"] as const).map((style) => (
                  <SelectItem key={style} value={style}>
                    {BADGE_STYLES[style]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-medium">Folders</h3>
              <div className="flex items-center gap-1">
                {scope === "own" && own ? (
                  <Button
                    size="sm"
                    variant="ghost-muted"
                    onClick={() => {
                      const { [mailbox.id]: _, ...rest } = layout.own;
                      setSidebarLayout({ ...layout, own: rest });
                      setScope("all");
                    }}
                  >
                    Use All mailboxes'
                  </Button>
                ) : null}
                <Select
                  value={scope}
                  items={{ all: "All mailboxes", own: `Only ${mailbox.name}` }}
                  onValueChange={(value) => {
                    if (value) setScope(value);
                  }}
                >
                  <SelectTrigger variant="pill" aria-label="Folders of">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end">
                    <SelectItem value="all">All mailboxes</SelectItem>
                    <SelectItem value="own">Only {mailbox.name}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex flex-col rounded-xl border border-border p-1.5">
              {arrangeFolders(defaultOrder, edited.order).flatMap((id) => {
                const folder = folders.find((f) => f.id === id);
                if (!folder) return [];
                const visibility = visibilityOf(edited, folder.id);
                const dropHere = drop?.id === folder.id ? drop : null;
                return (
                  <div
                    key={folder.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", folder.name);
                      setDragged(folder.id);
                    }}
                    onDragOver={(e) => {
                      if (!dragged) return;
                      e.preventDefault();
                      if (dragged === folder.id) {
                        setDrop(null);
                        return;
                      }
                      const box = e.currentTarget.getBoundingClientRect();
                      setDrop({ id: folder.id, after: e.clientY > box.top + box.height / 2 });
                    }}
                    onDrop={(e) => {
                      if (!dragged) return;
                      e.preventDefault();
                      if (drop) move(dragged, drop.id, drop.after);
                      endDrag();
                    }}
                    onDragEnd={endDrag}
                    className={cn(
                      "group relative flex h-10 items-center gap-2.5 rounded-lg ps-1 pe-1.5 text-sm",
                      dragged === folder.id && "opacity-40",
                    )}
                  >
                    {dropHere ? (
                      <span
                        aria-hidden
                        className={cn(
                          "pointer-events-none absolute inset-x-2 h-0.5 rounded-full bg-primary",
                          dropHere.after ? "-bottom-px" : "-top-px",
                        )}
                      />
                    ) : null}
                    <GripVerticalIcon
                      aria-hidden
                      className="size-4 shrink-0 cursor-grab text-faint-foreground group-hover:text-muted-foreground"
                    />
                    <span
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2.5 [&>svg]:size-4 [&>svg]:shrink-0",
                        visibility === "never" && "text-faint-foreground",
                      )}
                    >
                      {folder.icon}
                      <span className="truncate">{folder.name}</span>
                    </span>
                    <Select
                      value={visibility}
                      items={VISIBILITY_LABELS}
                      onValueChange={(value) => {
                        if (!value) return;
                        save({
                          ...edited,
                          visibility: { ...edited.visibility, [folder.id]: value },
                        });
                      }}
                    >
                      <SelectTrigger
                        variant="pill"
                        aria-label={`${folder.name} in the sidebar`}
                        className="border-transparent"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent align="end">
                        {(Object.keys(VISIBILITY_LABELS) as FolderVisibility[]).map((value) => (
                          <SelectItem key={value} value={value}>
                            {VISIBILITY_LABELS[value]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
