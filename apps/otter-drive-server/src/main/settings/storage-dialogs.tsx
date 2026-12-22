import * as S from "effect/Schema";
import { useState } from "react";
import { storageBackendResponseSchema, type StorageBackend } from "@otter/contracts/drive";
import {
  EMPTY_STORAGE_FORM,
  STORAGE_PRESETS,
  replacementKeys,
  storageFormComplete,
  storageInput,
  type StoragePreset,
} from "@otter/shared/drive-storage";
import { api } from "#/lib/api";
import { Dialog } from "@/ui/dialog";
import { Field } from "@/ui/field";
import { Input } from "@/ui/input";
import { RowSelect } from "@/ui/select";
import { toast } from "@/ui/toast";

const readStorageBackendResponse = S.decodeUnknownSync(storageBackendResponseSchema);

export function ConnectStorageDialog({
  open,
  onOpenChange,
  base,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  base: string;
  onConnected: () => void;
}) {
  const [preset, setPreset] = useState<StoragePreset>("aws");
  const [form, setForm] = useState(EMPTY_STORAGE_FORM);
  const [makeDefault, setMakeDefault] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const set =
    (key: keyof typeof EMPTY_STORAGE_FORM) => (event: React.ChangeEvent<HTMLInputElement>) =>
      setForm((current) => ({ ...current, [key]: event.target.value }));

  const complete = storageFormComplete(preset, form);

  async function connect() {
    setError(null);
    try {
      const result = readStorageBackendResponse(
        await api(base, {
          method: "POST",
          body: JSON.stringify(storageInput(preset, form, makeDefault)),
        }),
      ).data;
      setForm(EMPTY_STORAGE_FORM);
      onConnected();
      toast.success(`Connected ${result.name}`, {
        description: makeDefault
          ? "New uploads go there now."
          : "Choose it for new uploads whenever you like.",
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      throw reason;
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
      title="Connect storage"
      description="Drive checks the bucket (it writes, reads and deletes a small test file) before connecting it. Credentials are encrypted and never shown again."
      confirmLabel="Check and connect"
      confirmDisabled={!complete}
      onConfirm={connect}
    >
      <div className="flex flex-col gap-3">
        <Field label="Service">
          <RowSelect
            variant="field"
            ariaLabel="Service"
            value={preset}
            options={[...STORAGE_PRESETS]}
            onValueChange={(value) => setPreset(value as StoragePreset)}
          />
        </Field>
        {preset === "azure" ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Storage account">
              <Input value={form.account} onChange={set("account")} />
            </Field>
            <Field label="Container">
              <Input value={form.container} onChange={set("container")} />
            </Field>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Bucket">
              <Input value={form.bucket} onChange={set("bucket")} />
            </Field>
            {preset === "aws" || preset === "other" ? (
              <Field label="Region">
                <Input value={form.region} onChange={set("region")} placeholder="us-east-1" />
              </Field>
            ) : preset === "r2" ? (
              <Field label="Account ID">
                <Input value={form.r2Account} onChange={set("r2Account")} />
              </Field>
            ) : null}
          </div>
        )}
        {preset === "other" ? (
          <Field label="Endpoint">
            <Input
              value={form.endpoint}
              onChange={set("endpoint")}
              placeholder="https://s3.example.com"
            />
          </Field>
        ) : null}
        {preset === "azure" ? (
          <>
            <Field
              label="Blob endpoint"
              description="Leave empty for Azure’s public cloud; set it for Azure Government, China or a private endpoint."
            >
              <Input
                value={form.endpoint}
                onChange={set("endpoint")}
                placeholder="https://<account>.blob.core.windows.net"
              />
            </Field>
            <Field
              label="Account key"
              description="Or leave it empty and give a SAS token for the container."
            >
              <Input
                type="password"
                autoComplete="off"
                value={form.accountKey}
                onChange={set("accountKey")}
              />
            </Field>
            <Field label="SAS token">
              <Input
                type="password"
                autoComplete="off"
                value={form.sasToken}
                onChange={set("sasToken")}
                placeholder="sv=…&sig=…"
              />
            </Field>
          </>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field label={preset === "gcs" ? "HMAC access ID" : "Access key ID"}>
              <Input autoComplete="off" value={form.accessKeyId} onChange={set("accessKeyId")} />
            </Field>
            <Field label="Secret">
              <Input
                type="password"
                autoComplete="off"
                value={form.secretAccessKey}
                onChange={set("secretAccessKey")}
              />
            </Field>
          </div>
        )}
        {preset === "gcs" ? (
          <p className="text-xs text-muted-foreground">
            Create an HMAC key for a service account under Cloud Storage → Settings →
            Interoperability.
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Folder in the bucket">
            <Input value={form.prefix} onChange={set("prefix")} placeholder="otterdrive/" />
          </Field>
          <Field label="Name in Drive">
            <Input
              value={form.name}
              onChange={set("name")}
              placeholder={(preset === "azure" ? form.container : form.bucket) || "Company bucket"}
            />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            checked={makeDefault}
            onChange={(event) => setMakeDefault(event.target.checked)}
          />
          Store new uploads here
        </label>
        {error ? (
          <p role="alert" className="text-xs text-destructive-foreground">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

export function RotateKeysDialog({
  backend,
  onOpenChange,
  base,
  onRotated,
}: {
  backend: StorageBackend | null;
  onOpenChange: (open: boolean) => void;
  base: string;
  onRotated: () => void;
}) {
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [error, setError] = useState<string | null>(null);
  const azure = backend?.location.provider === "azure";
  const keys = backend && replacementKeys(backend.location.provider, first, second);

  async function rotate() {
    if (!backend || !keys) return;
    setError(null);
    try {
      await api(`${base}/${backend.id}`, {
        method: "PATCH",
        body: JSON.stringify(keys),
      });
      setFirst("");
      setSecond("");
      onRotated();
      toast.success("New keys work and are in use");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      throw reason;
    }
  }

  return (
    <Dialog
      open={Boolean(backend)}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
      title={`Replace keys for ${backend?.name ?? ""}`}
      description="Drive checks the new keys before it uses them; the old ones keep working until then."
      confirmLabel="Check and replace"
      confirmDisabled={!keys}
      onConfirm={rotate}
      size="small"
    >
      <div className="flex flex-col gap-3">
        <Field label={azure ? "Account key" : "Access key ID"}>
          <Input
            type={azure ? "password" : "text"}
            autoComplete="off"
            value={first}
            onChange={(event) => setFirst(event.target.value)}
          />
        </Field>
        <Field label={azure ? "Or a SAS token" : "Secret"}>
          <Input
            type="password"
            autoComplete="off"
            value={second}
            onChange={(event) => setSecond(event.target.value)}
          />
        </Field>
        {error ? (
          <p role="alert" className="text-xs text-destructive-foreground">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
