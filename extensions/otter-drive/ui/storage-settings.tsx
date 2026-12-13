import { describeLocation, OTTERWARE_STORAGE, storageOptions } from "@otter/shared/drive-storage";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { toast } from "@otter/ui/components/toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";

import { driveApi, type DriveFolder, type StorageBackend, type StorageChange } from "../shared/api";
import { when } from "../shared/documents";
import { errorText } from "../shared/hooks";
import { ConnectStorageDialog, RotateKeysDialog } from "./storage-dialogs";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

const usage = (files: number, bytes: number) =>
  `${files} ${files === 1 ? "file" : "files"}, ${formatBytes(bytes)}`;

export function StorageSection({ drive }: { drive: DriveFolder }) {
  const qc = useQueryClient();
  const queryKey = ["otter-drive", "storage", drive.id];
  const storage = useQuery({
    queryKey,
    queryFn: () => driveApi.storage(drive.id),
    retry: false,
  });
  const [connecting, setConnecting] = useState(false);
  const [rotating, setRotating] = useState<StorageBackend | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<StorageBackend | null>(null);
  const change = (c: StorageChange) => driveApi.changeStorage(drive.id, c);
  const refresh = () => qc.invalidateQueries({ queryKey });

  const setDefault = async (value: string) => {
    try {
      await change({ action: "default", backendId: value === OTTERWARE_STORAGE ? null : value });
      await refresh();
      toast.success("New uploads will go there");
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  const check = async (backend: StorageBackend) => {
    setChecking(backend.id);
    try {
      await change({ action: "verify", backendId: backend.id });
      await refresh();
      toast.success(`${backend.name} works`, {
        description: "Drive wrote, read and deleted a test file.",
      });
    } catch (error) {
      toast.error(`${backend.name} failed its check`, { description: errorText(error) });
    } finally {
      setChecking(null);
    }
  };

  const data = storage.data;
  const places = data ? storageOptions(data.backends) : [];
  return (
    <SettingsSection
      title="Storage"
      description="Where the drive keeps its documents. Connect your own bucket to keep them in your cloud account."
    >
      {storage.error ? (
        <SettingsRow title="Couldn't load its storage" description={errorText(storage.error)} />
      ) : !data ? (
        <SettingsRow title="Loading…" />
      ) : (
        <>
          <SettingsRow
            title="Store new documents in"
            description="Changing this moves nothing: each version stays where it was written."
            control={
              <Select
                value={data.defaultBackendId ?? OTTERWARE_STORAGE}
                items={places}
                onValueChange={(v) => {
                  if (v !== null) void setDefault(v);
                }}
              >
                <SelectTrigger aria-label="Storage for new uploads" className="w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {places.map((p) => (
                    <SelectItem key={p.value} value={p.value}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
          <SettingsRow
            title="Otterware storage"
            description={`Built in · ${usage(data.otterware.fileCount, data.otterware.byteSize)}`}
          />
          {data.backends.map((b) => (
            <SettingsRow
              key={b.id}
              title={
                <span className="flex items-center gap-2">
                  {b.name}
                  {b.isDefault ? (
                    <span className="rounded-md bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                      New uploads
                    </span>
                  ) : null}
                </span>
              }
              description={[
                describeLocation(b.location),
                usage(b.fileCount, b.byteSize),
                b.verifiedAt ? `checked ${when(b.verifiedAt)}` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              control={
                <div className="flex gap-1.5">
                  <Button size="sm" disabled={checking === b.id} onClick={() => void check(b)}>
                    {checking === b.id ? "Checking…" : "Check"}
                  </Button>
                  <Button size="sm" onClick={() => setRotating(b)}>
                    Replace keys
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setLeaving(b)}>
                    Disconnect
                  </Button>
                </div>
              }
            />
          ))}
          <SettingsRow
            title="Connect storage"
            description="Amazon S3, Google Cloud Storage, Azure Blob Storage, Cloudflare R2 or any S3-compatible service."
            control={
              <Button size="sm" onClick={() => setConnecting(true)}>
                Connect…
              </Button>
            }
          />
        </>
      )}
      {connecting ? (
        <ConnectStorageDialog
          close={() => setConnecting(false)}
          connect={async (input) => {
            const made = (await change({ action: "connect", input })) as { name: string };
            await refresh();
            toast.success(`Connected ${made.name}`, {
              description: input.makeDefault
                ? "New uploads go there now."
                : "Choose it for new uploads whenever you like.",
            });
          }}
        />
      ) : null}
      {rotating ? (
        <RotateKeysDialog
          backend={rotating}
          close={() => setRotating(null)}
          rotate={async (keys) => {
            await change({ action: "keys", backendId: rotating.id, keys });
            await refresh();
            toast.success("New keys work and are in use");
          }}
        />
      ) : null}
      {leaving ? (
        <Dialog
          open
          title={`Disconnect ${leaving.name}?`}
          description="Drive forgets its credentials; nothing in the bucket is deleted."
          onOpenChange={(open) => !open && setLeaving(null)}
          confirmLabel="Disconnect"
          confirmVariant="destructive"
          onConfirm={async () => {
            try {
              await change({ action: "disconnect", backendId: leaving.id });
            } catch (error) {
              toast.error(errorText(error));
              throw error;
            }
            await refresh();
            toast.success(`Disconnected ${leaving.name}`);
          }}
        />
      ) : null}
    </SettingsSection>
  );
}
