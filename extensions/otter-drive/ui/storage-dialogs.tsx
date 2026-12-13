import { useState, type ChangeEvent } from "react";
import { Checkbox } from "@otter/ui/components/checkbox";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";

import {
  EMPTY_STORAGE_FORM,
  STORAGE_PRESETS,
  replacementKeys,
  storageFormComplete,
  storageInput,
  type StoragePreset,
} from "@otter/shared/drive-storage";

import type { StorageBackend } from "../shared/api";
import { errorText } from "../shared/hooks";

export function ConnectStorageDialog({
  close,
  connect,
}: {
  close: () => void;
  connect: (input: Record<string, string | boolean>) => Promise<void>;
}) {
  const [preset, setPreset] = useState<StoragePreset>("aws");
  const [form, setForm] = useState(EMPTY_STORAGE_FORM);
  const [makeDefault, setMakeDefault] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof EMPTY_STORAGE_FORM) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm((current) => ({ ...current, [key]: e.target.value }));

  const complete = storageFormComplete(preset, form);

  const secret = (key: keyof typeof EMPTY_STORAGE_FORM, placeholder?: string) => (
    <Input
      type="password"
      autoComplete="off"
      value={form[key]}
      onChange={set(key)}
      placeholder={placeholder}
    />
  );

  return (
    <Dialog
      open
      size="large"
      title="Connect storage"
      description="Drive checks the bucket (it writes, reads and deletes a small test file) before connecting it. Credentials are encrypted and never shown again."
      onOpenChange={(open) => !open && close()}
      confirmLabel="Check and connect"
      confirmDisabled={!complete}
      onConfirm={async () => {
        setError(null);
        try {
          await connect(storageInput(preset, form, makeDefault));
        } catch (reason) {
          setError(errorText(reason));
          throw reason;
        }
      }}
    >
      <div className="flex flex-col gap-3">
        <Field label="Service" orientation="vertical">
          <Select
            value={preset}
            items={STORAGE_PRESETS}
            onValueChange={(v) => {
              if (v !== null) setPreset(v as StoragePreset);
            }}
          >
            <SelectTrigger aria-label="Service">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STORAGE_PRESETS.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {preset === "azure" ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Storage account" orientation="vertical">
              <Input value={form.account} onChange={set("account")} />
            </Field>
            <Field label="Container" orientation="vertical">
              <Input value={form.container} onChange={set("container")} />
            </Field>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Bucket" orientation="vertical">
              <Input value={form.bucket} onChange={set("bucket")} />
            </Field>
            {preset === "aws" || preset === "other" ? (
              <Field label="Region" orientation="vertical">
                <Input value={form.region} onChange={set("region")} placeholder="us-east-1" />
              </Field>
            ) : preset === "r2" ? (
              <Field label="Account ID" orientation="vertical">
                <Input value={form.r2Account} onChange={set("r2Account")} />
              </Field>
            ) : null}
          </div>
        )}
        {preset === "other" ? (
          <Field label="Endpoint" orientation="vertical">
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
              description="Leave it empty for Azure's public cloud; set it for Azure Government, China or a private endpoint."
              orientation="vertical"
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
              orientation="vertical"
            >
              {secret("accountKey")}
            </Field>
            <Field label="SAS token" orientation="vertical">
              {secret("sasToken", "sv=…&sig=…")}
            </Field>
          </>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field
              label={preset === "gcs" ? "HMAC access ID" : "Access key ID"}
              orientation="vertical"
            >
              <Input autoComplete="off" value={form.accessKeyId} onChange={set("accessKeyId")} />
            </Field>
            <Field label="Secret" orientation="vertical">
              {secret("secretAccessKey")}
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
          <Field label="Folder in the bucket" orientation="vertical">
            <Input value={form.prefix} onChange={set("prefix")} placeholder="otterdrive/" />
          </Field>
          <Field label="Name in Drive" orientation="vertical">
            <Input
              value={form.name}
              onChange={set("name")}
              placeholder={(preset === "azure" ? form.container : form.bucket) || "Company bucket"}
            />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <Checkbox checked={makeDefault} onCheckedChange={setMakeDefault} />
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
  close,
  rotate,
}: {
  backend: StorageBackend;
  close: () => void;
  rotate: (keys: Record<string, string>) => Promise<void>;
}) {
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [error, setError] = useState<string | null>(null);
  const azure = backend.location.provider === "azure";
  const keys = replacementKeys(backend.location.provider, first, second);
  return (
    <Dialog
      open
      size="small"
      title={`Replace keys for ${backend.name}`}
      description="Drive checks the new keys before it uses them; the old ones keep working until then."
      onOpenChange={(open) => !open && close()}
      confirmLabel="Check and replace"
      confirmDisabled={!keys}
      onConfirm={async () => {
        setError(null);
        try {
          if (keys) await rotate(keys);
        } catch (reason) {
          setError(errorText(reason));
          throw reason;
        }
      }}
    >
      <div className="flex flex-col gap-3">
        <Field label={azure ? "Account key" : "Access key ID"} orientation="vertical">
          <Input
            type={azure ? "password" : "text"}
            autoComplete="off"
            value={first}
            onChange={(e) => setFirst(e.target.value)}
          />
        </Field>
        <Field label={azure ? "Or a SAS token" : "Secret"} orientation="vertical">
          <Input
            type="password"
            autoComplete="off"
            value={second}
            onChange={(e) => setSecond(e.target.value)}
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
