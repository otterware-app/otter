# Issue Lists

This standalone package models a Linear-style integration with local projects. It adds
a workspace, two commands, search, a Mail action and two agent tools. It has no access to
Linear or a network service.

## Try it outside the repository

Copy this directory into a fresh folder. Set `SDK_ARCHIVE` to the absolute path of a
reviewed SDK tarball for this Otter build. Use Node 24 and npm.

```sh
npm install --prefix . --ignore-scripts --no-save "$SDK_ARCHIVE"
npm run validate
npm test
npm run test:catalog
```

[The author guide](../../docs/extension-authoring.md) explains how to build the SDK,
run the CLI and review the permission prompts. To start your own integration, use
`otter-extension init yourteam.issues` in an empty project. Otter reserves `fieldwork`
for the reviewed directory example, so a private or development install needs its own
publisher name.

## Try an update and rollback

`npm run test:catalog` also builds an independent Reading List example. In a development
build, import `reading-v1.otter.json`, create a shelf, add an item, then import
`reading-v2.otter.json`. Check that the item remains and the new Mail permission starts off.

For the desktop private catalog test, use a separate profile. Pin `private-v1.json` with
its printed SHA-256 digest and install Reading List. Switch to `private-v2.json` with its
own digest to review the update. Switch to `private-withdrawn.json` to test withdrawal
and rollback. The [private catalog instructions](../../docs/extension-authoring.md)
explain the paths and pins. Each file stays on this computer.
