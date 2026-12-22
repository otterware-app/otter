#!/usr/bin/env node
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import * as S from "effect/Schema";
import {
  EXTENSION_API_VERSION,
  buildCatalog,
  defineExtension,
  extensionPackageSchema,
  packExtension,
  readExtension,
  sha256,
} from "@otterware/sdk";
import sdk from "./package.json" with { type: "json" };

function init(id) {
  const template = JSON.parse(
    readFileSync(new URL("./dist/starter.json", import.meta.url), "utf8"),
  );
  const otter = defineExtension({ ...template.otter, id });
  const { validate, build, test } = template.scripts;
  const project = {
    name: "@" + otter.id.replace(".", "/"),
    version: template.version,
    private: true,
    type: "module",
    scripts: { validate, build, test },
    dependencies: { [sdk.name]: sdk.version },
    otter,
  };
  if (existsSync("package.json") || existsSync("contract.test.mjs"))
    throw new Error("Run init in a new directory without package.json or contract.test.mjs.");
  copyFileSync(
    new URL("./dist/contract.test.mjs", import.meta.url),
    "contract.test.mjs",
    constants.COPYFILE_EXCL,
  );
  writeFileSync("package.json", JSON.stringify(project, null, 2) + "\n", { flag: "wx" });
  console.log("Created " + id + ". Run npm test and npm run build.");
}

function reference() {
  const { schema } = S.toJsonSchemaDocument(S.toType(extensionPackageSchema), {
    onExcessProperty: "error",
  });
  // Optional surfaces allow undefined in JavaScript. In a package file they can only be omitted.
  const surfaces = schema.properties.otter.properties.contributes.properties;
  for (const surface of Object.values(surfaces)) {
    if (surface.anyOf) {
      Object.assign(surface, surface.anyOf[0]);
      delete surface.anyOf;
    }
    // Editors read a field's description beside its type.
    if (surface.allOf?.every((part) => Object.keys(part).join() === "description")) {
      Object.assign(surface, ...surface.allOf);
      delete surface.allOf;
    }
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...schema,
    additionalProperties: {},
  };
}

async function main([command, input, extra]) {
  if (command === "--version" && !input) {
    console.log(`${sdk.name} ${sdk.version} (Otter extension API ${EXTENSION_API_VERSION})`);
    return;
  }
  if (command === "init" && input && !extra) return init(input);
  if (command === "reference" && !input) {
    console.log(JSON.stringify(reference(), null, 2));
    return;
  }
  if (extra || (command !== "validate" && (command !== "build" || input)))
    throw new Error(
      "Usage: otter-extension init publisher.name | validate [file.otter.json] | build | reference | --version",
    );

  let release;
  if (input) release = await readExtension(readFileSync(input, "utf8"));
  else {
    const { version, otter } = JSON.parse(readFileSync("package.json", "utf8"));
    release = await packExtension({ version, otter });
  }
  const key = release.otter.id + "@" + release.version;
  console.log(key, release.sha256);
  if (command === "build") {
    const file = "dist/" + release.otter.id + ".otter.json";
    const catalog = JSON.stringify(await buildCatalog([release]));
    mkdirSync("dist", { recursive: true });
    writeFileSync(file, JSON.stringify(release));
    writeFileSync("dist/catalog.json", catalog);
    console.log(file, "and dist/catalog.json");
    console.log("Catalog SHA-256", await sha256(catalog));
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
