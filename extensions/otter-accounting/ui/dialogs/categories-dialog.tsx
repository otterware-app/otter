import { Button, IconButton } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { DraftInput } from "@otter/ui/components/input";
import { cn } from "@otter/ui/lib/utils";
import { ArchiveIcon, ArchiveRestoreIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { accountingApi, type Workspace, type Category } from "../../shared/api";
import { categoryTree } from "../../shared/filters";
import { useCategories } from "../../shared/hooks";
import { useChange, useDialogVisit } from "../actions";

export function CategoriesDialog({ workspace }: { workspace: Workspace }) {
  const { close } = useDialogVisit();
  const categories = useCategories(workspace.id).data ?? [];
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const [adding, setAdding] = useState<string | null | undefined>(undefined);
  const archived = categories.filter((c) => c.archived);
  const add = (name: string, parent: Category | null) => {
    setAdding(undefined);
    if (!name) return;
    void change(
      () =>
        accountingApi.createCategory(workspace.id, {
          name,
          kind: parent?.kind ?? "expense",
          parentId: parent?.id ?? null,
        }),
      `Added ${name}`,
    );
  };
  const row = (category: Category, child: boolean) => (
    <div key={category.id} className={cn("group flex h-8 items-center gap-1", child && "pl-5")}>
      <DraftInput
        size="sm"
        value={category.name}
        disabled={!writable}
        aria-label="Category name"
        className={cn(
          "border-transparent bg-transparent hover:border-border/70",
          !child && "font-medium",
        )}
        onCommit={(name) =>
          name &&
          void change(
            () => accountingApi.updateCategory(workspace.id, category.id, { name }),
            "Category renamed",
          )
        }
      />
      {writable ? (
        <IconButton
          label={category.archived ? "Restore" : "Archive"}
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() =>
            void change(
              () =>
                accountingApi.updateCategory(workspace.id, category.id, {
                  archived: !category.archived,
                }),
              category.archived ? `Restored ${category.name}` : `Archived ${category.name}`,
            )
          }
        >
          {category.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
        </IconButton>
      ) : null}
    </div>
  );
  const newRow = (parent: Category | null) => (
    <div className={cn("flex h-8 items-center", parent && "pl-5")}>
      <DraftInput
        autoFocus
        size="sm"
        value=""
        placeholder={parent ? `New in ${parent.name}` : "New category"}
        onCommit={(name) => add(name, parent)}
        onBlur={() => setAdding(undefined)}
      />
    </div>
  );
  return (
    <Dialog
      open
      size="large"
      title="Categories"
      description="Rename them, add your own, or archive what you don't use: an archived category stays on the entries that have it."
      onOpenChange={(open) => !open && close()}
    >
      <div className="-mx-1 flex max-h-[26rem] flex-col overflow-y-auto px-1">
        {categoryTree(categories).map((top) => (
          <div key={top.id} className="flex flex-col pb-1.5">
            <div className="flex items-center">
              <div className="min-w-0 flex-1">{row(top, false)}</div>
              {writable ? (
                <IconButton label={`Add to ${top.name}`} onClick={() => setAdding(top.id)}>
                  <PlusIcon />
                </IconButton>
              ) : null}
            </div>
            {top.children.map((child) => row(child, true))}
            {adding === top.id ? newRow(top) : null}
          </div>
        ))}
        {adding === null ? newRow(null) : null}
        {archived.length ? (
          <div className="flex flex-col border-t border-border/60 pt-2">
            <span className="px-2 pb-1 text-xs text-muted-foreground">Archived</span>
            {archived.map((c) => row(c, false))}
          </div>
        ) : null}
      </div>
      {writable ? (
        <Button size="sm" className="mt-3 self-start" onClick={() => setAdding(null)}>
          <PlusIcon />
          New category
        </Button>
      ) : null}
    </Dialog>
  );
}
