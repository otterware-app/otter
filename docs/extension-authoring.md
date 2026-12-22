# Installable extensions

Use one extension for one integration. A work project and a personal project can be two
connections to the same extension. Add a command, tool or Mail action to give it another
entry point. Add a module when people need a place to work.

Otter's first installable format describes **local lists**. The host supplies the UI, storage
and actions. A package contains JSON only. It cannot ship scripts, open arbitrary URLs, call
a network service, access credentials or render custom components. Richer host capabilities
go through code review alongside the [bundled extensions](architecture.md).

## Start without an Otter checkout

Use Node 24, npm and a reviewed `@otterware/sdk` tarball for the Otter build you target.
Verify its digest against the one you received from the maintainer and set `SDK_ARCHIVE`
to its absolute path. The only registry dependency is Effect. This preview uses local SDK
archives. There is no public publishing command or public package registry for Otter extensions.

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

Choose your own publisher and extension ID at `init`. The command creates `package.json`
and `contract.test.mjs`, refusing to overwrite either. Keep the SDK archive available to
repeat the install on another computer. The starter uses the
[same example](../examples/linear-extension/package.json) that Otter reviews for its directory.
It models a Linear-style issue list entirely on the device. It never connects to Linear.

- Edit `package.json#otter`. Generate an editor reference with
  `./node_modules/.bin/otter-extension reference > otter.schema.json`. Associate it with
  `package.json` in your editor. The schema describes fields, actions and limits. Run
  `npm run validate` for cross-field checks such as the exact set of required permissions.
- Adapt `contract.test.mjs` when changing actions. `npm test` calls the SDK's
  `resolveContributions(manifest, grants)`, the same function Otter uses. Test denied access,
  read without write, write without read and subject access independently. The resolver
  answers which actions grants allow. The running host also checks the platform, installation,
  active user, connection, selection and approval for each invocation.
- `npm run build` writes `dist/studio.issues.otter.json` and a single-release
  `dist/catalog.json`. For a different ID, substitute it in the filename. The printed
  package digest identifies the version and normalized manifest. The catalog digest covers
  the exact feed text. Recheck a delivered artifact with `npm run validate -- <file>`.

### Try it in the app

Sign in to a development build and open **Settings → Extensions → Import file**. Choose the
`.otter.json` file. Allow local storage and add two projects. Create an issue from the
command palette, then find it by title. Allow access to selected subjects, open a message and
confirm its subject and destination. Check that the other project stays empty. Grant only
agent read and check the available tools. Add agent write and review the approval prompt.

To test adding a workspace later, omit `contributes.modules` from the first build. After
importing it, restore that field, increment `version` and import the new file. The extension
ID, existing project IDs and data stay the same. No router or registry edit is needed.

| Host                                   | Reviewed directory    | Development import | Pinned private feed                     |
| -------------------------------------- | --------------------- | ------------------ | --------------------------------------- |
| macOS and Linux                        | Yes                   | Development builds | Absolute local path                     |
| Web                                    | Yes                   | Development builds | No configuration in the stock web shell |
| Otter Mail and Otter Agents for iPhone | Bundled features only | No                 | No                                      |

## Write the manifest

See the [SDK API example](../packages/extension-sdk/README.md#use-the-api-directly)
for a minimal package. `defineExtension` validates the manifest. `packExtension` accepts
`{ version, otter }` and returns the release with its digest. Both use the same schemas as
Otter. The generated editor schema also permits unrelated npm fields outside `otter`.
The installed artifact accepts only `version`, `otter` and `sha256`.

- Use the numeric `apiVersion` from the starter and a stable `publisher.name` ID of up to 37 characters.
  Each segment starts with a lowercase ASCII letter and uses lowercase letters, digits and
  single interior hyphens. `otter` and `otterware` are reserved. Reviewed sources reserve the
  entire publisher namespace, including `fieldwork` for the directory example.
- Supply `name`, `description`, `dataUse`, `platforms`, `permissions` and `contributes`.
  State what users can do and which data leaves the originating surface. The supported
  platforms are `mac`, `linux` and `web`.
- Use numeric `major.minor.patch` versions without suffixes or leading zeros. Each component
  can have up to seven digits. Change the version for every edit to released content.
- Each contribution has an `id` and a plain-text `title`. IDs are unique within a surface,
  use the segment rules above and have up to 20 characters. Titles have up to 64.
  Provide one connection type and at least one command, tool, message action or module.

<!-- sdk-surfaces -->

| Field                 | Entries | Host behavior                                                                        |
| --------------------- | ------- | ------------------------------------------------------------------------------------ |
| `modules`             | 0–1     | A workspace to list, add and complete items.                                         |
| `connectionProviders` | 1       | One type of local list. Each connection owns an independent list.                    |
| `commands`            | 0–6     | Palette commands. A list command also enables search.                                |
| `messageActions`      | 0–1     | Copy only the confirmed subject of a selected message with mail.readSelectedSubject. |
| `tools`               | 0–4     | Use agent.read for list and agent.write for create. Both expose list names.          |
| `settings`            | 0–1     | A label for managing connections in Settings.                                        |

<!-- /sdk-surfaces -->

Use `action: "create"` or `action: "list"` for commands and tools. A Mail action always
uses `"create"`. Request exactly the permissions needed, including `storage.local`. Without
local storage, no action is active. Revoking an agent grant removes the matching tools.
A Mail action passes the mailbox, message ID and confirmed subject to the host. Otter checks
the subject again before saving. Other headers, bodies and attachments stay out of the action.
Agent writes follow the chat's approval policy. Remembered approval is scoped to the package,
version, activation, action and connection. Grant changes, disabling, updates and rollback
reset that scope.

## Target the current API

**External extensions can break between Otter builds.** Each host accepts exactly its current
external API. The manifest, catalog and every release in that catalog must declare the same
numeric `apiVersion`. An earlier or later API fails validation, even with a valid digest.
One incompatible release invalidates the entire feed.

Run `./node_modules/.bin/otter-extension --version` to see the installed SDK version and its
required API number. The starter pins the SDK exactly. TypeScript authors can use
`EXTENSION_API_VERSION` from `@otterware/sdk`. The SDK version, API number and your package's
`version` identify different things.

After an API change, use the SDK for the target host, regenerate the editor reference and
adapt your source to the current contract. Rerun validation, contract tests and the app
walkthrough. Keep the package ID, bump the package version and rebuild. Verify the complete
feed before distributing its new pin. Rollback works only between trusted package releases
on the current API.

## Distribute a reviewed or private release

A digest detects changes. It cannot identify a publisher on its own. Review the publisher's
control of the namespace, source revision, build provenance, requested access and normalized
artifact through a trusted channel. Record the approved ID, version and digest. Never reuse
a released version for new bytes.

### Otter directory

The [curated directory](../packages/runtime/src/catalog/directory.json) ships with the app.
A maintainer can prepare a reviewable diff with
`node scripts/extension-catalog.ts --add=/path/to/reviewed.otter.json`. For a revision of
the bundled example, bump its version and run `node scripts/extension-catalog.ts`.
The generator keeps prior releases on the current API and rejects edits to a released version.
Withdraw one version with `node scripts/extension-catalog.ts --withdraw=publisher.name@1.2.3`.
These commands edit the directory locally. The next app release carries the reviewed change.

### Private distribution

An approved operator can distribute the same release through a pinned feed. The SDK's
`buildCatalog(releases, revoked)` accepts releases and a list of `{ id, version }` withdrawals.
Keep only current-API releases in the feed. Serialize the catalog once and use `sha256(json)`
on that exact string. Provision the pin separately from the file. A digest taken from an
untrusted download offers no independent verification.

On desktop, set both variables before launching Otter. Use a separate test profile for
private distribution because the private feed reserves the publisher for its own releases.

```sh
export OTTER_EXTENSION_CATALOG="/absolute/path/to/dist/catalog.json"
export OTTER_EXTENSION_CATALOG_SHA256="<trusted 64-character lowercase digest>"
```

Restart with each new file and pin. The host checks the exact UTF-8 text, including whitespace,
and verifies each package. A bad pin, unreadable file or publisher collision disables the private
feed. The curated directory remains usable. A custom host can supply `Platform.privateCatalog()`
after checking a signature against its own trust root. Return `{ json, sha256 }` for a trusted
feed or `undefined` for no feed. Reject the promise on failure so Otter can display a warning.
The catalog service exposes `replacePrivateCatalog` for a host policy change. Renderer calls
cannot change trusted pins.

## Installation and data lifetime

Installations, permissions, connections and records belong to one Otter account on one device.
An update or rollback switches release and grants in a single transaction. New permissions
require consent. Keep the previous trusted release on the current API to offer rollback. Withdrawing
or omitting an installed release makes it inactive. Disabling an extension or revoking a grant
keeps its data. Removing a connection deletes that list. Uninstalling deletes all its lists.
Signing out or replacing the account erases the device's copy. Session expiry hides the copy
until the same account reconnects.

A device supports 32 installed extensions per account, 20 connections per extension and
500 items per connection. Titles hold up to 300 characters. Palette and tool searches return
up to 25 items. Package files have a 32,768-character limit and feeds have a 1,048,576-character
limit, with at most 128 releases and 512 withdrawals per feed.

## Maintainer checks

From an Otter checkout with dependencies installed, build the SDK with pnpm so the
published entry points target compiled JavaScript. Share the tarball and its trusted digest.
Regenerate the table above after changing a contribution schema.

```sh
out=$(mktemp -d)
(cd packages/extension-sdk && pnpm pack --pack-destination "$out")
shasum -a 256 "$out"/otterware-sdk-*.tgz
node scripts/extension-catalog.ts --docs
node scripts/extension-catalog.ts --check
node --test scripts/extension-catalog.test.ts
```

The offline smoke test packs the SDK and the locally installed copy of Effect, starts with
an empty npm cache and installs both in disposable projects. It runs the starter, checks the
generated reference, rejects an altered release and exercises the independent example.
For a manual private-feed exercise, copy [the example](../examples/linear-extension/) to a
clean directory, install the SDK tarball there and run `npm run test:catalog`. This builds
`private-v1.json`, `private-v2.json` and `private-withdrawn.json` and prints each pin.
Use them in order to exercise the update, added permission and withdrawal.
