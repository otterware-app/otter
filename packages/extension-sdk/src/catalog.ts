import { z } from "zod";
import {
  EXTENSION_API_VERSION,
  digest,
  extensionApiVersion,
  manifest,
  packageId,
} from "./manifest.ts";

const version = z.string().regex(/^(?:0|[1-9]\d{0,6})\.(?:0|[1-9]\d{0,6})\.(?:0|[1-9]\d{0,6})$/);
export const extensionPackageSchema = z.strictObject({
  version: version.describe("Numeric major.minor.patch. Bump for every changed release."),
  otter: manifest,
});
export const releaseSchema = extensionPackageSchema.extend({ sha256: digest });
const withdrawal = z.strictObject({ id: packageId, version });
const catalog = z.strictObject({
  apiVersion: extensionApiVersion,
  releases: z.array(releaseSchema).max(128),
  revoked: z.array(withdrawal).max(512),
});

export type ExtensionRelease = z.infer<typeof releaseSchema>;
export type ExtensionCatalog = z.infer<typeof catalog>;

export const MAX_RELEASE_CHARS = 32_768;
export const MAX_CATALOG_CHARS = 1_048_576;

export async function sha256(json: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

export async function packExtension(
  input: z.input<typeof extensionPackageSchema>,
): Promise<ExtensionRelease> {
  const parsed = extensionPackageSchema.parse(input);
  const release = { ...parsed, sha256: await sha256(JSON.stringify(parsed)) };
  if (JSON.stringify(release).length > MAX_RELEASE_CHARS)
    throw new Error("Extension is too large.");
  return release;
}

export async function verifyRelease(input: unknown): Promise<ExtensionRelease> {
  const { sha256, version, otter } = releaseSchema.parse(input);
  const release = await packExtension({ version, otter });
  if (sha256 !== release.sha256) throw new Error("Extension digest mismatch.");
  return release;
}

export async function readExtension(json: string): Promise<ExtensionRelease> {
  if (json.length > MAX_RELEASE_CHARS) throw new Error("Extension is too large.");
  return verifyRelease(JSON.parse(json));
}

export async function buildCatalog(
  releases: readonly ExtensionRelease[],
  revoked: ExtensionCatalog["revoked"] = [],
): Promise<ExtensionCatalog> {
  return verifyCatalog({ apiVersion: EXTENSION_API_VERSION, releases, revoked });
}

export async function verifyCatalog(input: unknown): Promise<ExtensionCatalog> {
  const result = catalog.parse(input);
  if (JSON.stringify(result).length > MAX_CATALOG_CHARS) throw new Error("Catalog is too large.");
  const seen = new Set<string>();
  for (const release of result.releases) {
    const key = release.otter.id + "@" + release.version;
    if (seen.has(key)) throw new Error("An extension version must appear only once.");
    seen.add(key);
  }
  const withdrawn = new Set(result.revoked.map(({ id, version }) => id + "@" + version));
  if (withdrawn.size !== result.revoked.length)
    throw new Error("An extension version can be withdrawn only once.");
  await Promise.all(result.releases.map(verifyRelease));
  result.releases.sort((a, b) =>
    a.otter.id === b.otter.id
      ? compareVersions(b.version, a.version)
      : a.otter.id < b.otter.id
        ? -1
        : 1,
  );
  return result;
}

export async function readCatalog(json: string, expectedDigest: string): Promise<ExtensionCatalog> {
  if (json.length > MAX_CATALOG_CHARS) throw new Error("Catalog is too large.");
  if ((await sha256(json)) !== digest.parse(expectedDigest))
    throw new Error("Catalog digest mismatch.");
  return verifyCatalog(JSON.parse(json));
}
