import * as S from "effect/Schema";
import { createStorageBackendInputSchema } from "@otter/contracts/drive";
import { describe, expect, it } from "vite-plus/test";

import {
  describeLocation,
  EMPTY_STORAGE_FORM,
  replacementKeys,
  storageFormComplete,
  storageInput,
  storageOptions,
} from "./drive-storage.ts";

const form = {
  ...EMPTY_STORAGE_FORM,
  bucket: "docs",
  accessKeyId: "test-id",
  secretAccessKey: "test-secret",
  r2Account: " account ",
  endpoint: "https://storage.example.org",
  account: "test-account",
  container: "files",
  accountKey: "test-key",
  sasToken: "test-token",
};

describe("Drive storage forms", () => {
  it("keeps the built-in destination first and lists only backend names and ids", () => {
    const backends = [{ id: "team", name: "Team", location: { provider: "azure" } }];
    expect(storageOptions(backends)).toEqual([
      { value: "otterware", label: "Otterware storage" },
      { value: "team", label: "Team" },
    ]);
  });

  it("only requires the fields shown for the selected service", () => {
    const base = { ...form, r2Account: " ", endpoint: "", accountKey: "", sasToken: "" };
    expect(storageFormComplete("aws", base)).toBe(true);
    expect(storageFormComplete("gcs", base)).toBe(true);
    expect(storageFormComplete("r2", base)).toBe(false);
    expect(storageFormComplete("other", base)).toBe(false);
    expect(storageFormComplete("azure", base)).toBe(false);
    expect(storageFormComplete("azure", { ...base, accountKey: "test", bucket: "" })).toBe(true);
  });

  it("only submits the chosen service's fields after switching providers", () => {
    const bucket = {
      name: "docs",
      bucket: form.bucket,
      prefix: "otterdrive/",
      makeDefault: true,
      accessKeyId: form.accessKeyId,
      secretAccessKey: form.secretAccessKey,
    };
    const aws = { ...bucket, provider: "s3", region: "us-east-1" };
    expect(storageInput("aws", form, true)).toEqual(aws);
    expect(storageInput("gcs", form, true)).toEqual({ ...bucket, provider: "gcs" });
    expect(storageInput("other", form, true)).toEqual({ ...aws, endpoint: form.endpoint });
    expect(storageInput("r2", form, true)).toEqual({
      ...aws,
      region: "auto",
      endpoint: "https://account.r2.cloudflarestorage.com",
    });
    const azure = storageInput("azure", form, false);
    expect(azure).toEqual({
      name: "files",
      provider: "azure",
      prefix: "otterdrive/",
      makeDefault: false,
      account: form.account,
      container: "files",
      endpoint: form.endpoint,
      sasToken: form.sasToken,
    });
    const accountKey = storageInput("azure", { ...form, sasToken: " ", endpoint: " " }, false);
    expect(S.decodeUnknownSync(createStorageBackendInputSchema)(accountKey)).toMatchObject({
      accountKey: form.accountKey,
    });
    expect(accountKey).not.toHaveProperty("endpoint");
    expect(accountKey).not.toHaveProperty("sasToken");
  });

  it("keeps key replacement separate from connection settings", () => {
    expect(replacementKeys("azure", "", "token")).toEqual({ sasToken: "token" });
    expect(replacementKeys("azure", "key", "token")).toEqual({ accountKey: "key" });
    expect(replacementKeys("azure", " ", "")).toBeNull();
    expect(replacementKeys("gcs", "id", " ")).toBeNull();
    expect(replacementKeys("s3", "id", "secret")).toEqual({
      accessKeyId: "id",
      secretAccessKey: "secret",
    });
  });

  it("shows a bucket's prefix and custom host without the rest of the endpoint", () => {
    expect(
      describeLocation({
        provider: "s3",
        endpoint: "https://storage.example.org/path?query=test",
        bucket: "docs",
        prefix: "files/",
        region: "auto",
        pathStyle: true,
      }),
    ).toBe("docs/files at storage.example.org");
  });
});
