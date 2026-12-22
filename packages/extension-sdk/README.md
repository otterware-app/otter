# @otterware/sdk

Build a declarative extension for Otter with Node 24 and ESM. Otter reads a JSON artifact,
renders the declared surfaces and runs local list operations. Your build code stays on your machine.

## Start in an empty directory

Set `SDK_ARCHIVE` to the absolute path of the reviewed SDK tarball for your Otter build.
The SDK has one dependency, Effect. npm needs access to it through a registry, a populated
cache or an additional local tarball. You can use the SDK with plain JavaScript or TypeScript.
No Otter checkout, global CLI or account is required to build and test an extension.

```sh
mkdir issues
cd issues
npm install --prefix . --ignore-scripts --no-save "$SDK_ARCHIVE"
./node_modules/.bin/otter-extension --version
./node_modules/.bin/otter-extension init studio.issues
npm run validate
npm test
npm run build
npm run validate -- dist/studio.issues.otter.json
```

Choose a unique `publisher.name` for your own project. Edit `package.json#otter` and
`contract.test.mjs` together. The starter shows a Linear-style issue list with local project
connections, a Mail action, commands, a workspace and two independently granted agent tools.
It has no connection to Linear. The tests use the same permission resolver as the app.

Run `./node_modules/.bin/otter-extension reference > otter.schema.json` for an editor schema
generated from the validators. `npm run validate` also enforces cross-field rules. Build writes
a standalone artifact and a single-release `dist/catalog.json`. The command performs no
upload or publication.

## Target the current API

The external API can break between Otter builds. The CLI reports its SDK version and the
only accepted `apiVersion`. The starter pins this SDK exactly. Manifests, catalogs and all
releases they contain must use the current API. After a breaking change, use the SDK for
the target host, update your source and rebuild with a new package version. Each released
ID and version keeps its original digest. Rollback requires a trusted earlier package
release built for the same current API.

## Use the API directly

```js
import { writeFile } from "node:fs/promises";
import {
  EXTENSION_API_VERSION,
  defineExtension,
  packExtension,
  resolveContributions,
} from "@otterware/sdk";

const otter = defineExtension({
  apiVersion: EXTENSION_API_VERSION,
  id: "studio.reading-list",
  name: "Reading List",
  description: "Save titles for later.",
  dataUse: "Stores titles locally on this device.",
  platforms: ["mac", "linux", "web"],
  permissions: ["storage.local"],
  contributes: {
    connectionProviders: [{ id: "shelf", title: "Shelf" }],
    modules: [{ id: "reading", title: "Reading" }],
    commands: [{ id: "add", title: "Add a book", action: "create" }],
  },
});

console.log(resolveContributions(otter, ["storage.local"]));
const release = await packExtension({ version: "1.0.0", otter });
await writeFile("reading.otter.json", JSON.stringify(release));
console.log(release.sha256);
```

- `defineExtension` validates the manifest. `resolveContributions` returns the surfaces allowed
  by a set of grants, or `null` without local storage. The host checks availability, connection
  ownership and approvals again when a user or agent acts.
- `packExtension` validates the `{ version, otter }` subset of a project and hashes its
  normalized contents. `readExtension` verifies the artifact. For direct use with Effect
  Schema, decode `extensionPackageSchema` with `{ onExcessProperty: "error" }`.
- `buildCatalog(releases, revoked)` assembles reviewed releases and withdrawals. Provision
  the trusted SHA-256 separately. `readCatalog(json, pinnedDigest)` verifies the feed and releases.
- `@otterware/sdk/host` exposes the host request schemas, installed-state types and grant resolution.

In a development build of Otter, choose **Settings → Extensions → Import file**.
See the [authoring guide](https://github.com/otterware-app/otter/blob/main/docs/extension-authoring.md)
for the current contract, release review, private sources and the data lifetime.
