import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { MAX_CATALOG_CHARS } from "@otterware/sdk";

export async function privateCatalog(env: NodeJS.ProcessEnv = process.env) {
  const file = env.OTTER_EXTENSION_CATALOG;
  const sha256 = env.OTTER_EXTENSION_CATALOG_SHA256;
  if (!file && !sha256) return;
  if (!file || !isAbsolute(file) || !sha256 || !/^[0-9a-f]{64}$/.test(sha256))
    throw new Error("Specify a private catalog file and its SHA-256 digest.");
  // Inspect the opened descriptor without waiting on a pipe or reading a device.
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_CATALOG_CHARS * 4)
      throw new Error("Invalid private catalog file.");
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("The private catalog changed during startup.");
    const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      buffer.subarray(0, offset),
    );
    if (json.length > MAX_CATALOG_CHARS) throw new Error("Invalid private catalog file.");
    return { json, sha256 };
  } finally {
    await handle.close();
  }
}
