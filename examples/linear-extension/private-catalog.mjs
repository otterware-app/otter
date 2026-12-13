import { writeFile } from "node:fs/promises";
import { defineExtension, packExtension, buildCatalog, sha256 } from "@otterware/sdk";

const first = defineExtension({
  apiVersion: 1,
  id: "studio.reading-list",
  name: "Reading List",
  description: "Save titles for later and mark them as read.",
  dataUse: "Stores reading lists on this device.",
  platforms: ["mac", "linux", "web"],
  permissions: ["storage.local"],
  contributes: {
    connectionProviders: [{ id: "shelf", title: "Shelf" }],
    commands: [
      { id: "add", title: "Add to reading list", action: "create" },
      { id: "find", title: "Search reading list", action: "list" },
    ],
    modules: [{ id: "reading", title: "Reading" }],
    settings: [{ id: "shelves", title: "Shelves" }],
  },
});

const second = defineExtension({
  ...first,
  dataUse: "Stores titles locally. Saving an email copies only its subject after you confirm.",
  permissions: [...first.permissions, "mail.readSelectedSubject"],
  contributes: {
    ...first.contributes,
    messageActions: [{ id: "read-later", title: "Add to reading list", action: "create" }],
  },
});

const original = await packExtension({ version: "1.0.0", otter: first });
const updated = await packExtension({ version: "2.0.0", otter: second });
await writeFile("reading-v1.otter.json", JSON.stringify(original));
await writeFile("reading-v2.otter.json", JSON.stringify(updated));

for (const [file, contents] of [
  ["private-v1.json", await buildCatalog([original])],
  ["private-v2.json", await buildCatalog([original, updated])],
  [
    "private-withdrawn.json",
    await buildCatalog([original], [{ id: first.id, version: updated.version }]),
  ],
]) {
  const json = JSON.stringify(contents);
  await writeFile(file, json);
  console.log(file, await sha256(json));
}
