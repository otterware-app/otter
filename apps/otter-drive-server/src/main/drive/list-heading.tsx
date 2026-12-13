import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDownIcon, ChevronRightIcon, SearchIcon, UploadIcon, XIcon } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/menu";
import { IconButton } from "@/ui/button";
import { HintTooltip } from "@/ui/tooltip";
import { cn } from "@/lib/utils";
import { useDrive } from "../drive-context";
import { folderLabel, folderPath } from "../folders";
import { shortcutLabel } from "../keybindings/commands";
import { FolderMenuItems } from "./folder-menu";
import { requestUpload } from "./upload-dialog";

const OPEN_SEARCH_EVENT = "otterdrive:open-search";
let searchRequested = false;

/** Opens the list's search field (/, the palette), now or as soon as the
 *  list shows. */
export function requestOpenSearch() {
  searchRequested = true;
  window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
}

export function ListHeading({
  loading,
  query,
  onQueryChange,
  onOpenFirst,
}: {
  loading: boolean;
  query: string;
  onQueryChange: (query: string | undefined) => void;
  onOpenFirst: ((key: "Enter" | "ArrowDown") => void) | null;
}) {
  const { folder, sharedView } = useDrive();
  const searchPlaceholder = sharedView
    ? "Search Shared with me"
    : `Search ${folder ? folderLabel(folder) : "documents"}`;
  const searchRef = useRef<HTMLInputElement>(null);
  const [searching, setSearching] = useState(Boolean(query));
  const showSearch = searching || Boolean(query);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- A query in the URL (a link, Back) opens the field.
    if (query) setSearching(true);
  }, [query]);
  useEffect(() => {
    const openSearch = () => {
      searchRequested = false;
      setSearching(true);
      requestAnimationFrame(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
      });
    };
    window.addEventListener(OPEN_SEARCH_EVENT, openSearch);
    if (searchRequested) openSearch();
    return () => window.removeEventListener(OPEN_SEARCH_EVENT, openSearch);
  }, []);

  return showSearch ? (
    <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full bg-foreground/[0.06] ps-3 pe-2 focus-within:bg-foreground/[0.08]">
      <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
      <input
        ref={searchRef}
        type="text"
        autoFocus={!query}
        value={query}
        placeholder={searchPlaceholder}
        aria-label="Search documents"
        spellCheck={false}
        onChange={(event) => onQueryChange(event.target.value || undefined)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            if (query) onQueryChange(undefined);
            else setSearching(false);
            event.currentTarget.blur();
          }
          if (onOpenFirst && (event.key === "ArrowDown" || event.key === "Enter")) {
            event.preventDefault();
            event.currentTarget.blur();
            onOpenFirst(event.key);
          }
        }}
        onBlur={(event) => {
          if (!event.currentTarget.value) setSearching(false);
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-placeholder"
      />
      {query ? (
        <button
          type="button"
          aria-label="Clear search"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onQueryChange(undefined);
            searchRef.current?.focus();
          }}
          className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted-foreground text-canvas outline-none hover:bg-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <XIcon className="size-2.5" strokeWidth={3} />
        </button>
      ) : null}
    </div>
  ) : (
    <>
      <div className="flex min-w-0 flex-1 items-center text-sm text-muted-foreground">
        {loading ? " " : <FolderLocation />}
      </div>
      <HintTooltip label="Search" hint={shortcutLabel("search.focus")} side="bottom">
        <IconButton
          label={searchPlaceholder}
          onClick={() => {
            setSearching(true);
            requestAnimationFrame(() => searchRef.current?.focus());
          }}
        >
          <SearchIcon className="size-4" />
        </IconButton>
      </HintTooltip>
    </>
  );
}

function FolderLocation() {
  const { folder, folders, sharedView, openFolder, openShared } = useDrive();
  if (sharedView) return <Breadcrumbs trail={[{ label: "Shared with me" }]} />;
  if (!folder) return null;
  const path = folderPath(folders, folder);
  return (
    <Breadcrumbs
      trail={[
        ...(path[0]?.parentId ? [{ label: "Shared with me", onClick: openShared }] : []),
        ...path.map((item) => ({
          label: folderLabel(item),
          onClick: () => openFolder(item),
          contextMenu: <FolderMenuItems folder={item} onOpen={() => openFolder(item)} />,
        })),
      ]}
      menu={
        <>
          {folder.role !== "viewer" ? (
            <>
              <DropdownMenuItem
                icon={<UploadIcon />}
                accelerator={shortcutLabel("document.upload")}
                onClick={requestUpload}
              >
                Upload files or a folder
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <FolderMenuItems
            folder={folder}
            onDeleted={(deleted) => {
              const parent = folders.find((item) => item.id === deleted.parentId);
              if (parent) openFolder(parent);
            }}
          />
        </>
      }
    />
  );
}

function Breadcrumbs({
  trail,
  menu,
}: {
  trail: Array<{
    label: string;
    onClick?: (() => void) | undefined;
    /** Its folder's menu, on right-click. */
    contextMenu?: ReactNode;
  }>;
  /** What the open folder's crumb offers (New folder, Share, Rename…), on
   *  click and on right-click. */
  menu?: ReactNode;
}) {
  const shown = trail.length > 3 ? [trail[0]!, { label: "…" }, ...trail.slice(-2)] : trail;
  return (
    <nav aria-label="Location" className="flex min-w-0 items-center">
      <ol className="flex min-w-0 items-center">
        {shown.map((crumb, index) => {
          const last = index === shown.length - 1;
          const contextMenu =
            last && menu ? menu : "contextMenu" in crumb ? crumb.contextMenu : undefined;
          const content =
            last && menu ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      aria-current="page"
                      className="flex max-w-full items-center gap-0.5 rounded-md py-0.5 ps-1 pe-0.5 font-medium text-foreground outline-none hover:bg-accent-surface focus-visible:ring-2 focus-visible:ring-focus-ring data-popup-open:bg-accent-surface"
                    />
                  }
                >
                  <span className="truncate">{crumb.label}</span>
                  <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-56">
                  {menu}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : crumb.onClick && !last ? (
              <button
                type="button"
                onClick={crumb.onClick}
                className="max-w-full truncate rounded-md px-1 py-0.5 text-muted-foreground outline-none hover:bg-accent-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                {crumb.label}
              </button>
            ) : (
              <span
                aria-current={last ? "page" : undefined}
                className={cn(
                  "block truncate px-1",
                  last ? "font-medium text-foreground" : undefined,
                )}
              >
                {crumb.label}
              </span>
            );
          return (
            // oxlint-disable-next-line react/no-array-index-key -- A trail's position is part of a crumb's identity: names can repeat.
            <Fragment key={`${index}:${crumb.label}`}>
              {index > 0 ? (
                <ChevronRightIcon
                  aria-hidden
                  className="mx-0.5 size-3.5 shrink-0 text-muted-foreground/70"
                />
              ) : null}
              <li
                className={cn("min-w-0", last ? "shrink truncate" : "max-w-32 shrink-0 truncate")}
              >
                {contextMenu ? (
                  <ContextMenu>
                    <ContextMenuTrigger>{content}</ContextMenuTrigger>
                    <ContextMenuContent className="min-w-56">{contextMenu}</ContextMenuContent>
                  </ContextMenu>
                ) : (
                  content
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
