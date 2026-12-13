import { useState } from "react";
import { CATALOG_LIMITS, type CatalogEntry, type CatalogRequest } from "@otterware/sdk/host";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Input } from "@otter/ui/components/input";
import { SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { useCatalogChange } from "./state";

export function itemCount(count: number) {
  return count === 1 ? "1 item" : `${count} items`;
}

export function AddConnection({
  session,
  id,
  label,
}: {
  session: CatalogRequest;
  id: string;
  label: string;
}) {
  const [name, setName] = useState("");
  const change = useCatalogChange(session);
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (change.isPending || !name.trim()) return;
        change.mutate({ op: "connect", id, name: name.trim() }, { onSuccess: () => setName("") });
      }}
    >
      <Input
        aria-label={`${label} name`}
        placeholder={`${label} name`}
        maxLength={CATALOG_LIMITS.name}
        value={name}
        onChange={(event) => setName(event.target.value)}
        disabled={change.isPending}
      />
      <Button type="submit" variant="primary" disabled={!name.trim() || change.isPending}>
        Add
      </Button>
    </form>
  );
}

export function Connections({ session, entry }: { session: CatalogRequest; entry: CatalogEntry }) {
  const change = useCatalogChange(session);
  const { installed, id } = entry;
  if (!installed) return null;
  const label = installed.release.otter.contributes.connectionProviders[0].title;
  const canAdd = !entry.blocked && installed.enabled && installed.grants.includes("storage.local");
  if (!canAdd && !installed.connections.length) return null;
  return (
    <SettingsSection
      title="Connections"
      description="Each connection keeps a separate list on this device."
    >
      {installed.connections.map((connection) => (
        <SettingsRow
          key={connection.id}
          title={connection.name}
          description={itemCount(connection.count)}
          control={
            <Dialog
              trigger={
                <Button variant="ghost-destructive" size="sm">
                  Disconnect
                </Button>
              }
              title={`Disconnect ${connection.name}?`}
              description={`This deletes ${itemCount(connection.count)} from this device. You can’t undo this.`}
              confirmLabel="Disconnect"
              confirmVariant="destructive"
              onConfirm={async () => {
                await change.mutateAsync({ op: "disconnect", id, connectionId: connection.id });
              }}
            />
          }
        />
      ))}
      {canAdd && installed.connections.length < CATALOG_LIMITS.connections ? (
        <SettingsRow
          title={`Add ${label.toLowerCase()}`}
          control={<AddConnection session={session} id={id} label={label} />}
        />
      ) : null}
    </SettingsSection>
  );
}
