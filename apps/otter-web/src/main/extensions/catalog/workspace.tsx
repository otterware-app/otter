import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { recordsQuery } from "@otter/client/catalog";
import { readableError } from "@otter/client/errors";
import { CATALOG_LIMITS, type CatalogConnection, type CatalogRequest } from "@otterware/sdk/host";
import { Button } from "@otter/ui/components/button";
import { Checkbox } from "@otter/ui/components/checkbox";
import { Input } from "@otter/ui/components/input";
import { SidebarAction, SidebarBody, SidebarRow } from "@otter/ui/components/sidebar";
import { cn } from "@otter/ui/lib/utils";
import { FolderIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { appApi } from "../../app-api";
import type { WorkspaceProps, WorkspaceMainProps } from "../types";
import { AddConnection, itemCount } from "./connections";
import { useAction, useDirectory } from "./state";

function useList(id: string, location: string) {
  const { snapshot } = useDirectory();
  const entry = snapshot?.entries.find((entry) => entry.id === id && !entry.blocked);
  const installed = entry?.installed;
  if (
    !snapshot ||
    !entry?.activation ||
    !installed?.enabled ||
    !installed.grants.includes("storage.local")
  )
    return;
  const manifest = installed.release.otter;
  const module = manifest.contributes.modules?.[0];
  if (!module) return;
  const connections = installed.connections;
  const selected = connections.find((connection) => connection.id === location) ?? connections[0];
  return {
    session: snapshot,
    activation: entry.activation,
    manifest,
    module,
    connections,
    selected,
  };
}

export function ListSidebar({ id, location, go }: WorkspaceProps & { id: string }) {
  const list = useList(id, location);
  if (!list) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col pt-(--sidebar-content-inset)">
      <SidebarAction
        label="Manage extension"
        icon={<SettingsIcon />}
        onClick={() => void appApi.openSettings({ pane: "extensions", item: id })}
      />
      <SidebarBody>
        {list.connections.map((connection) => (
          <SidebarRow
            key={connection.id}
            icon={<FolderIcon />}
            title={connection.name}
            selected={list.selected?.id === connection.id}
            badge={connection.count || undefined}
            onClick={() => go({ location: connection.id })}
          />
        ))}
      </SidebarBody>
    </div>
  );
}

export function ListWorkspace({
  id,
  location,
  titleLeading,
  titleTrailing,
  item,
}: WorkspaceMainProps & { id: string }) {
  const list = useList(id, location);
  if (!list) return null;
  const { manifest, module, selected, session, activation } = list;
  const label = manifest.contributes.connectionProviders[0].title;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        data-toolbar=""
        className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-workspace px-4"
      >
        {titleLeading}
        <span className="flex-1 truncate text-sm font-medium">{module.title}</span>
        {titleTrailing}
      </div>
      {selected ? (
        <Items
          key={activation + selected.id}
          activation={activation}
          session={session}
          id={id}
          connection={selected}
          contributionId={module.id}
          item={item}
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <FolderIcon className="size-8 text-muted-foreground" />
          <h2 className="font-medium">Add a {label.toLowerCase()} to get started</h2>
          <p className="max-w-sm text-sm text-muted-foreground">{manifest.description}</p>
          <AddConnection session={session} id={id} label={label} />
        </div>
      )}
    </div>
  );
}

function Items({
  session,
  activation,
  id,
  connection,
  contributionId,
  item,
}: {
  session: CatalogRequest;
  activation: string;
  id: string;
  connection: CatalogConnection;
  contributionId: string;
  item: string | null;
}) {
  const [title, setTitle] = useState("");
  const [filter, setFilter] = useState("");
  const target = { surface: "module" as const, id, connectionId: connection.id, contributionId };
  const action = useAction(session);
  const items = useQuery(recordsQuery(session, activation, { ...target, action: "list" }));
  const needle = filter.toLowerCase().trim();
  const matches = items.data?.filter((item) => item.title.toLowerCase().includes(needle));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-5 px-7 pt-8 pb-16">
        <div className="flex flex-wrap items-end gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-2xl font-medium">{connection.name}</h1>
            <p className="mt-1 text-body text-muted-foreground">
              {itemCount(connection.count)} · On this device
            </p>
          </div>
          {connection.count > 5 || filter ? (
            <Input
              aria-label="Filter list"
              className="w-48"
              placeholder="Filter list"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          ) : null}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim() || action.isPending) return;
            action.mutate(
              { ...target, action: "create", title: title.trim() },
              {
                onSuccess: () => {
                  setTitle("");
                  setFilter("");
                },
              },
            );
          }}
        >
          <Input
            className="flex-1"
            aria-label="New item"
            placeholder="Add an item"
            maxLength={CATALOG_LIMITS.title}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            disabled={action.isPending}
          />
          <Button type="submit" variant="primary" disabled={!title.trim() || action.isPending}>
            <PlusIcon /> Add
          </Button>
        </form>
        {items.error ? (
          <p role="alert" className="text-sm text-error-foreground">
            {readableError(items.error)}
          </p>
        ) : null}
        {matches?.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {needle ? "No matching items" : "No items yet"}
          </p>
        ) : null}
        <ul className="divide-y divide-border">
          {matches?.map((record) => (
            <li key={record.id} className={cn(item === record.id && "bg-accent-surface")}>
              <label className="flex cursor-pointer items-start gap-3 px-2 py-3">
                <Checkbox
                  className="mt-0.5"
                  aria-label={record.title}
                  checked={record.completed}
                  disabled={action.isPending}
                  onCheckedChange={(completed) =>
                    action.mutate({ ...target, action: "complete", recordId: record.id, completed })
                  }
                />
                <span
                  className={cn(
                    "text-sm break-words",
                    record.completed && "text-muted-foreground line-through",
                  )}
                >
                  {record.title}
                </span>
              </label>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
