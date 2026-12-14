import type { WorkspaceMainProps, WorkspaceProps } from "@otter/otter-web/extension-kit";
import { Button } from "@otter/ui/components/button";
import { Input } from "@otter/ui/components/input";
import { SidebarAction, SidebarBody, SidebarSwitcher } from "@otter/ui/components/sidebar";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeftIcon, FolderPlusIcon, SearchIcon, UploadIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { SHARED, driveLabel } from "../shared/api";
import { useDriveStatus, usePlace } from "../shared/hooks";
import { openDialog } from "./actions";
import { DocumentView } from "./document";
import { DocumentList } from "./document-list";
import { DriveMark, SharedMark } from "./drive-mark";
import { OtterDriveIcon } from "./icon";
import { ListFilters, setFilters, useFilters } from "./list-filters";
import { Overview } from "./overview";
import { useUpload } from "./use-upload";
import { TitleBar } from "@otter/ui/components/title-bar";

export const MINE = "mine";

export function DriveSidebar({ location, item, go }: WorkspaceProps) {
  const status = useDriveStatus();
  const connected = status.data?.connected === true;
  const filters = useFilters();
  const place = usePlace(location, filters);
  const upload = useUpload(place.folder?.id, go);
  const [searching, setSearching] = useState(filters.query !== "");
  const searchRef = useRef<HTMLInputElement>(null);
  const sharedOn = !(status.data?.hidden ?? []).includes(SHARED);
  const { folder } = place;
  const parentId = folder && place.drive?.id !== folder.id ? folder.parentId : null;
  const closeSearch = () => {
    setFilters({ query: "" });
    setSearching(false);
  };

  if (!connected) return <div className="flex min-h-0 min-w-0 flex-1 flex-col" />;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col pt-(--sidebar-content-inset)">
        <SidebarAction
          icon={<SearchIcon />}
          label="Search"
          onClick={() => {
            setSearching(true);
            requestAnimationFrame(() => searchRef.current?.focus());
          }}
        />
        {place.writable ? (
          <SidebarAction
            icon={<UploadIcon />}
            label={upload.busy ? "Uploading…" : "Upload"}
            onClick={upload.pick}
          />
        ) : null}
        {place.writable && folder ? (
          <SidebarAction
            icon={<FolderPlusIcon />}
            label="New folder"
            onClick={() =>
              openDialog({
                type: "newFolder",
                parent: folder,
                onCreated: (id) => go({ location: id }),
              })
            }
          />
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col gap-workspace px-(--sidebar-content-inset) pt-(--workspace-gap)">
        <SidebarSwitcher
          selectedId={place.sharedWithMe ? SHARED : (place.drive?.id ?? null)}
          onSelect={(id) => go({ location: id })}
          items={[
            ...place.drives.map((d) => ({
              id: d.id,
              label: driveLabel(d),
              icon: <DriveMark folder={d} />,
            })),
            ...(sharedOn ? [{ id: SHARED, label: "Shared with me", icon: <SharedMark /> }] : []),
          ]}
        />
        {searching ? (
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-sidebar-muted-foreground" />
            <Input
              ref={searchRef}
              value={filters.query}
              placeholder="Search documents"
              aria-label="Search documents"
              size="sm"
              className="search-field pr-7 pl-8 text-body"
              onChange={(e) => setFilters({ query: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                closeSearch();
              }}
            />
            <button
              type="button"
              aria-label="Close search"
              className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-pill text-sidebar-muted-foreground hover:bg-row-highlight hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
              onClick={closeSearch}
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        ) : null}
        <ListFilters filters={filters} sharedWithMe={place.sharedWithMe} />
      </div>
      <SidebarBody>
        {parentId && folder ? (
          <button
            type="button"
            onClick={() => go({ location: parentId })}
            className="mb-1 flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-body text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
          >
            <ChevronLeftIcon className="size-4 shrink-0" />
            <span className="truncate">{folder.name}</span>
          </button>
        ) : null}
        <DocumentList place={place} filters={filters} item={item} go={go} />
      </SidebarBody>
    </div>
  );
}

export function DriveMain(props: WorkspaceMainProps) {
  const status = useDriveStatus();
  const filters = useFilters();
  const place = usePlace(props.location, filters);
  if (status.data && !status.data.connected) return <SignInScreen {...props} />;
  return props.item ? (
    <DocumentView key={props.item} {...props} id={props.item} folderId={place.folder?.id} />
  ) : (
    <Overview
      place={place}
      filters={filters}
      go={props.go}
      titleLeading={props.titleLeading}
      titleTrailing={props.titleTrailing}
    />
  );
}

/** Signed out of Otter (the desktop app works without it): Drive is the Otter account's. */
function SignInScreen({ titleLeading, titleTrailing }: WorkspaceMainProps) {
  const navigate = useNavigate();
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <TitleBar leading={titleLeading} trailing={titleTrailing}>
        <span className="min-w-0 flex-1" />
      </TitleBar>
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
        <OtterDriveIcon className="size-14 rounded-2xl shadow-sm margin:shadow-none" />
        <div className="flex max-w-sm flex-col gap-1.5">
          <h2 className="text-lg font-medium text-foreground">Your documents, beside your mail</h2>
          <p className="text-sm text-muted-foreground">
            Sign in to Otter to browse, preview and upload your drives&apos; documents here.
          </p>
        </div>
        <Button
          variant="primary"
          onClick={() =>
            void navigate({
              to: "/settings/$pane/$item",
              params: { pane: "accounts", item: "otter" },
            })
          }
        >
          Sign in to Otter
        </Button>
      </div>
    </div>
  );
}
