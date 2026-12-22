import * as S from "effect/Schema";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { driveStorageResponseSchema, type StorageBackend } from "@otter/contracts/drive";
import { describeLocation, OTTERWARE_STORAGE, storageOptions } from "@otter/shared/drive-storage";
import { api } from "#/lib/api";
import { Button } from "@/ui/button";
import { RowSelect } from "@/ui/select";
import { toast } from "@/ui/toast";
import { formatBytes, formatRelative } from "../drive/documents";
import { folderLabel } from "../folders";
import { DriveScope, useSettingsDrive } from "./drive-scope";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settings-ui";
import { ConnectStorageDialog, RotateKeysDialog } from "./storage-dialogs";

const readDriveStorageResponse = S.decodeUnknownSync(driveStorageResponseSchema);

export function StoragePane() {
  const { drive } = useSettingsDrive();
  const owner = Boolean(drive && !drive.parentId && drive.role === "owner");
  const queryClient = useQueryClient();
  const queryKey = ["drive-storage", drive?.id];
  const base = drive ? `/api/v1/folders/${drive.id}/storage` : "";
  const query = useQuery({
    queryKey,
    enabled: owner,
    queryFn: async () => readDriveStorageResponse(await api(base)).data,
  });
  const [connectOpen, setConnectOpen] = useState(false);
  const [rotating, setRotating] = useState<StorageBackend | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey });

  async function setDefault(value: string) {
    try {
      await api(base, {
        method: "PATCH",
        body: JSON.stringify({
          defaultBackendId: value === OTTERWARE_STORAGE ? null : value,
        }),
      });
      await refresh();
      toast.success("New uploads will go there");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  async function check(backend: StorageBackend) {
    setChecking(backend.id);
    try {
      await api(`${base}/${backend.id}/verify`, { method: "POST" });
      await refresh();
      toast.success(`${backend.name} works`, {
        description: "Drive wrote, read and deleted a test file.",
      });
    } catch (error) {
      toast.error(`${backend.name} failed its check`, {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setChecking(null);
    }
  }

  async function disconnect(backend: StorageBackend) {
    if (
      !confirm(
        `Disconnect ${backend.name}? Drive forgets its credentials; nothing in the bucket is deleted.`,
      )
    )
      return;
    try {
      await api(`${base}/${backend.id}`, { method: "DELETE" });
      await refresh();
      toast.success(`Disconnected ${backend.name}`);
    } catch (error) {
      toast.error("Could not disconnect it", {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const data = query.data;
  return (
    <SettingsPageContainer
      scope={<DriveScope />}
      title="Storage"
      description={
        drive
          ? `Where ${folderLabel(drive)} keeps its documents. Connect your own bucket to keep them in your cloud account.`
          : "Where a drive keeps its documents."
      }
      action={
        owner ? (
          <Button variant="accent" onClick={() => setConnectOpen(true)}>
            Connect storage
          </Button>
        ) : null
      }
    >
      {!owner ? (
        <p className="px-4 text-sm text-muted-foreground">
          Only the drive’s owner manages where it stores documents.
        </p>
      ) : query.error ? (
        <p role="alert" className="px-4 text-sm text-destructive-foreground">
          {query.error.message}
        </p>
      ) : data ? (
        <>
          <SettingsSection title="New uploads">
            <SettingsRow
              title="Store new documents in"
              description="Changing this moves nothing: each version stays where it was written."
              control={
                <RowSelect
                  ariaLabel="Storage for new uploads"
                  value={data.defaultBackendId ?? OTTERWARE_STORAGE}
                  options={storageOptions(data.backends)}
                  onValueChange={(value) => void setDefault(value)}
                />
              }
            />
          </SettingsSection>
          <SettingsSection title="Connected storage">
            <SettingsRow
              title="Otterware storage"
              description={`Built in · ${usage(data.otterware.fileCount, data.otterware.byteSize)}`}
            />
            {data.backends.map((backend) => (
              <SettingsRow
                key={backend.id}
                title={
                  <span className="flex items-center gap-2">
                    {backend.name}
                    {backend.isDefault ? (
                      <span className="rounded-md bg-accent-surface px-1.5 py-0.5 text-2xs text-muted-foreground">
                        New uploads
                      </span>
                    ) : null}
                  </span>
                }
                description={[
                  describeLocation(backend.location),
                  usage(backend.fileCount, backend.byteSize),
                  backend.verifiedAt ? `checked ${formatRelative(backend.verifiedAt)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                control={
                  <>
                    <Button
                      size="sm"
                      disabled={checking === backend.id}
                      onClick={() => void check(backend)}
                    >
                      {checking === backend.id ? "Checking…" : "Check"}
                    </Button>
                    <Button size="sm" onClick={() => setRotating(backend)}>
                      Replace keys
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost-destructive"
                      onClick={() => void disconnect(backend)}
                    >
                      Disconnect
                    </Button>
                  </>
                }
              />
            ))}
          </SettingsSection>
        </>
      ) : null}
      {drive && owner ? (
        <>
          <ConnectStorageDialog
            open={connectOpen}
            onOpenChange={setConnectOpen}
            base={base}
            onConnected={() => void refresh()}
          />
          <RotateKeysDialog
            backend={rotating}
            onOpenChange={(open) => !open && setRotating(null)}
            base={base}
            onRotated={() => void refresh()}
          />
        </>
      ) : null}
    </SettingsPageContainer>
  );
}

function usage(files: number, bytes: number) {
  return `${files} ${files === 1 ? "file" : "files"}, ${formatBytes(bytes)}`;
}
