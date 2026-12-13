import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, onTestFinished } from "vite-plus/test";
import { MAX_CATALOG_CHARS, sha256 } from "@otterware/sdk";
import { privateCatalog } from "./private-catalog.ts";

async function folder() {
  const temp = await mkdtemp(join(tmpdir(), "otter-catalog-"));
  onTestFinished(() => rm(temp, { recursive: true, force: true }));
  return temp;
}
const configuration = (file: string, digest = "a".repeat(64)) => ({
  OTTER_EXTENSION_CATALOG: file,
  OTTER_EXTENSION_CATALOG_SHA256: digest,
});
it("requires both a local absolute path and an independently configured digest", async () => {
  expect(await privateCatalog({})).toBeUndefined();
  for (const env of [
    { OTTER_EXTENSION_CATALOG: "/missing" },
    configuration("relative"),
    configuration("/missing", "invalid"),
    configuration("https://example.test/items"),
  ])
    await expect(privateCatalog(env)).rejects.toThrow("digest");
});
it("preserves the pinned bytes, including whitespace and a Unicode title", async () => {
  const content = ' {"title":"Liste 📔"}\n';
  const file = join(await folder(), "list.json");
  await writeFile(file, content);
  const digest = await sha256(content);
  expect(await privateCatalog(configuration(file, digest))).toEqual({
    json: content,
    sha256: digest,
  });
  expect((await privateCatalog(configuration(file)))?.sha256).not.toBe(digest);
});
it("rejects non-files, excessive content and invalid UTF-8 before parsing", async () => {
  const dir = await folder();
  const file = join(dir, "list.json");
  await expect(privateCatalog(configuration(dir))).rejects.toThrow();
  for (const data of [
    "a".repeat(MAX_CATALOG_CHARS + 1),
    Buffer.from([0xc3, 0x28]),
    Buffer.alloc(MAX_CATALOG_CHARS * 4 + 1),
  ]) {
    await writeFile(file, data);
    await expect(privateCatalog(configuration(file))).rejects.toThrow();
  }
});
