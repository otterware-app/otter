import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { recordsQuery } from "@otter/client/catalog";
import { readableError } from "@otter/client/errors";
import {
  CATALOG_LIMITS,
  type CatalogConnection,
  type CatalogRequest,
  type CatalogSelection,
} from "@otterware/sdk/host";
import { Dialog } from "@otter/ui/components/dialog";
import { Input } from "@otter/ui/components/input";
import { SettingsSelect } from "@otter/ui/components/settings";
import { toast } from "@otter/ui/components/toast";
import { cn } from "@otter/ui/lib/utils";
import { useAction } from "./state";

export type Prompt = {
  session: CatalogRequest;
  activation: string;
  id: string;
  contributionId: string;
  title: string;
  list: string;
  connections: CatalogConnection[];
} & (
  | { action: "list"; connectionId?: string; query?: string }
  | { action: "create"; selection?: CatalogSelection }
);

export function ActionDialog({ prompt, close }: { prompt: Prompt; close(): void }) {
  const { session, id, contributionId, title, list, connections } = prompt;
  const [connectionId, select] = useState(
    (prompt.action === "list" && prompt.connectionId) || connections[0].id,
  );
  const [text, setText] = useState(prompt.action === "list" ? (prompt.query ?? "") : "");
  const action = useAction(session);
  const target = { id, contributionId, connectionId };
  const selection = prompt.action === "create" ? prompt.selection : null;
  const search = prompt.action === "list";
  const confirm = async () => {
    await action.mutateAsync(
      selection
        ? { ...target, action: "create", surface: "message", selection, confirmed: true }
        : { ...target, action: "create", surface: "command", title: text.trim() },
      {
        onSuccess: () =>
          toast.success(
            `Added to ${connections.find((item) => item.id === connectionId)?.name ?? list}`,
          ),
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={title}
      description={`${list} · ${id}`}
      confirmLabel="Add"
      onConfirm={search ? undefined : confirm}
      confirmDisabled={!selection && !text.trim()}
    >
      <div className="space-y-4">
        {selection ? (
          <div className="space-y-2 text-sm">
            <p className="text-muted-foreground">
              Only this subject will be copied to the list on this device.
            </p>
            <p className="max-h-32 overflow-auto rounded-md bg-accent-surface p-3 break-words">
              {selection.subject}
            </p>
          </div>
        ) : (
          <Input
            aria-label={search ? "Search items" : "Item title"}
            placeholder={search ? "Search items" : "Item title"}
            maxLength={search ? CATALOG_LIMITS.query : CATALOG_LIMITS.title}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        )}
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">Connection</span>
          {connections.length === 1 ? (
            <span className="truncate">{connections[0].name}</span>
          ) : (
            <SettingsSelect
              value={connectionId}
              ariaLabel="Connection"
              onValueChange={select}
              options={connections.map((connection) => ({
                label: connection.name,
                value: connection.id,
              }))}
            />
          )}
        </div>
        {search ? (
          <Results session={session} activation={prompt.activation} {...target} text={text} />
        ) : null}
      </div>
    </Dialog>
  );
}

function Results({
  session,
  activation,
  id,
  connectionId,
  contributionId,
  text,
}: CatalogRequestProps) {
  const query = useQuery(
    recordsQuery(session, activation, {
      surface: "command",
      action: "list",
      id,
      connectionId,
      contributionId,
    }),
  );
  if (query.error) return <p role="alert">{readableError(query.error)}</p>;
  const needle = text.trim().toLowerCase();
  const matches = query.data?.filter((item) => item.title.toLowerCase().includes(needle));
  return (
    <ul className="max-h-64 divide-y divide-border overflow-auto text-sm">
      {matches?.map((record) => (
        <li
          key={record.id}
          className={cn(
            "py-2 break-words",
            record.completed && "text-muted-foreground line-through",
          )}
        >
          {record.title}
        </li>
      ))}
      {!matches?.length ? (
        <li className="py-2 text-muted-foreground">
          {query.isLoading ? "Loading…" : "No matching items"}
        </li>
      ) : null}
    </ul>
  );
}

type CatalogRequestProps = Pick<Prompt, "activation" | "session" | "id" | "contributionId"> & {
  connectionId: string;
  text: string;
};
