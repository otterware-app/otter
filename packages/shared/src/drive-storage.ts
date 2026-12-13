import type {
  CreateStorageBackendInput,
  StorageBackend,
  StorageLocation,
  StorageProvider,
} from "@otter/contracts/drive";

export const OTTERWARE_STORAGE = "otterware";

export function storageOptions(backends: Pick<StorageBackend, "id" | "name">[]) {
  return [
    { value: OTTERWARE_STORAGE, label: "Otterware storage" },
    ...backends.map(({ id, name }) => ({ value: id, label: name })),
  ];
}

export const STORAGE_PRESETS = [
  { value: "aws", label: "Amazon S3" },
  { value: "gcs", label: "Google Cloud Storage" },
  { value: "azure", label: "Azure Blob Storage" },
  { value: "r2", label: "Cloudflare R2" },
  { value: "other", label: "Other S3-compatible" },
] as const;
export type StoragePreset = (typeof STORAGE_PRESETS)[number]["value"];

export const EMPTY_STORAGE_FORM = {
  name: "",
  bucket: "",
  region: "",
  endpoint: "",
  r2Account: "",
  prefix: "otterdrive/",
  accessKeyId: "",
  secretAccessKey: "",
  account: "",
  container: "",
  accountKey: "",
  sasToken: "",
};
type StorageForm = typeof EMPTY_STORAGE_FORM;

export function storageFormComplete(preset: StoragePreset, form: StorageForm) {
  if (preset === "azure")
    return Boolean(
      form.account.trim() &&
      form.container.trim() &&
      (form.accountKey.trim() || form.sasToken.trim()),
    );
  return Boolean(
    form.bucket.trim() &&
    form.accessKeyId.trim() &&
    form.secretAccessKey.trim() &&
    (preset !== "r2" || form.r2Account.trim()) &&
    (preset !== "other" || form.endpoint.trim()),
  );
}

export function storageInput(
  preset: StoragePreset,
  form: StorageForm,
  makeDefault: boolean,
): CreateStorageBackendInput {
  const name = form.name.trim() || (preset === "azure" ? form.container : form.bucket).trim();
  const common = { name, prefix: form.prefix, makeDefault };
  if (preset === "azure")
    return {
      ...common,
      provider: "azure",
      account: form.account,
      container: form.container,
      ...(form.endpoint.trim() ? { endpoint: form.endpoint } : {}),
      ...(form.sasToken.trim() ? { sasToken: form.sasToken } : { accountKey: form.accountKey }),
    };

  const bucket = {
    bucket: form.bucket,
    accessKeyId: form.accessKeyId,
    secretAccessKey: form.secretAccessKey,
  };
  if (preset === "gcs") return { ...common, ...bucket, provider: "gcs" };
  return {
    ...common,
    ...bucket,
    provider: "s3",
    region: preset === "r2" ? "auto" : form.region.trim() || "us-east-1",
    ...(preset === "r2"
      ? { endpoint: `https://${form.r2Account.trim()}.r2.cloudflarestorage.com` }
      : preset === "other"
        ? { endpoint: form.endpoint }
        : {}),
  };
}

export function replacementKeys(
  provider: StorageProvider,
  first: string,
  second: string,
): Record<string, string> | null {
  if (provider === "azure") {
    if (first.trim()) return { accountKey: first };
    return second.trim() ? { sasToken: second } : null;
  }
  return first.trim() && second.trim() ? { accessKeyId: first, secretAccessKey: second } : null;
}

export function describeLocation(location: StorageLocation) {
  const prefix = location.prefix ? `/${location.prefix.replace(/\/$/, "")}` : "";
  switch (location.provider) {
    case "s3":
      return location.endpoint
        ? `${location.bucket}${prefix} at ${new URL(location.endpoint).host}`
        : `Amazon S3 · ${location.bucket}${prefix} (${location.region})`;
    case "gcs":
      return `Google Cloud Storage · ${location.bucket}${prefix}`;
    case "azure":
      return `Azure · ${location.account}/${location.container}${prefix}`;
  }
}
