import * as S from "effect/Schema";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { format } from "vite-plus/fmt";
import {
  buildCatalog,
  packExtension,
  readExtension,
  verifyCatalog,
  type ExtensionCatalog,
  type ExtensionRelease,
} from "../packages/extension-sdk/src/index.ts";

const directory = new URL("../packages/runtime/src/catalog/directory.json", import.meta.url);
const example = new URL("../examples/linear-extension/package.json", import.meta.url);
const guide = new URL("../docs/extension-authoring.md", import.meta.url);

const key = (release: ExtensionRelease) => release.otter.id + "@" + release.version;

export function includeRelease(
  prior: ExtensionCatalog,
  release: ExtensionRelease,
  withdraw?: string,
) {
  const versions = new Map(prior.releases.map((item) => [key(item), item]));
  const existing = versions.get(key(release));
  if (existing && existing.sha256 !== release.sha256)
    throw new Error("This version already has another digest. Bump the package version.");
  versions.set(key(release), release);
  const revoked = [...prior.revoked];
  if (withdraw !== undefined) {
    const target = versions.get(withdraw);
    if (!target) throw new Error("Unknown release. Specify --withdraw=publisher.name@1.2.3.");
    if (!revoked.some(({ id, version }) => id + "@" + version === withdraw))
      revoked.push({ id: target.otter.id, version: target.version });
  }
  return buildCatalog([...versions.values()], revoked);
}

export async function generateDirectory({
  add,
  withdraw,
}: { add?: string; withdraw?: string } = {}) {
  const prior = await verifyCatalog(JSON.parse(await readFile(directory, "utf8")));
  const { version, otter } = JSON.parse(await readFile(example, "utf8"));
  let catalog = await includeRelease(prior, await packExtension({ version, otter }), withdraw);
  if (add !== undefined)
    catalog = await includeRelease(catalog, await readExtension(await readFile(add, "utf8")));
  const { code, errors } = await format(directory.pathname, JSON.stringify(catalog));
  if (errors.length) throw new Error("Could not format the extension directory.");
  return code;
}

const surfaces = S.Struct({
  required: S.Array(S.String),
  properties: S.Record(S.String, S.Struct({ maxItems: S.Int, description: S.String })),
});
const readReference = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({
      properties: S.Struct({
        otter: S.Struct({ properties: S.Struct({ contributes: surfaces }) }),
      }),
    }),
  ),
);

export async function generateGuide() {
  const cli = fileURLToPath(new URL("../packages/extension-sdk/cli.mjs", import.meta.url));
  const reference = readReference(
    execFileSync(process.execPath, [cli, "reference"], { encoding: "utf8" }),
  );
  const { required, properties } = reference.properties.otter.properties.contributes;
  const table = [
    "| Field | Entries | Host behavior |",
    "| --- | --- | --- |",
    ...Object.entries(properties).map(([field, { maxItems, description }]) => {
      const count = required.includes(field) ? String(maxItems) : "0–" + maxItems;
      return "| `" + field + "` | " + count + " | " + description + " |";
    }),
  ];
  const { code, errors } = await format(guide.pathname, table.join("\n"));
  const original = await readFile(guide, "utf8");
  const section = /<!-- sdk-surfaces -->[\s\S]*?<!-- \/sdk-surfaces -->/;
  if (errors.length || !section.test(original)) throw new Error("Cannot update the SDK table.");
  return original.replace(section, "<!-- sdk-surfaces -->\n\n" + code + "\n<!-- /sdk-surfaces -->");
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      docs: { type: "boolean" },
      check: { type: "boolean" },
      add: { type: "string" },
      withdraw: { type: "string" },
    },
  });
  if (Object.keys(values).length > 1)
    throw new Error(
      "Usage: node scripts/extension-catalog.ts [--check | --docs | --add=file.otter.json | --withdraw=publisher.name@1.2.3]",
    );
  if (values.docs) {
    await writeFile(guide, await generateGuide());
  } else if (values.check) {
    if ((await readFile(directory, "utf8")) !== (await generateDirectory()))
      throw new Error("Run node scripts/extension-catalog.ts to update the directory.");
    if ((await readFile(guide, "utf8")) !== (await generateGuide()))
      throw new Error("Run node scripts/extension-catalog.ts --docs to update the SDK table.");
  } else {
    await writeFile(directory, await generateDirectory(values));
  }
}
