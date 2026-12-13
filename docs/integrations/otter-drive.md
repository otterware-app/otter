# Otter Drive feature boundary

Otter Drive (https://drive.otterware.app, Otterware's documents) is the Otter account's: it has
no sign-in of its own. It does not own mailbox sync, mail storage, Otter account preferences, or
relay data. Drive requests can start when someone opens a document, searches or saves.
Saving mail sends the selected attachment or the email body as one HTML page to the drive
the user picks. Everyone with access to that drive can see it.

## Owned modules

Otter Drive is a built-in extension: the `extensions/otter-drive` package
(`@otter/extension-otter-drive`).

- `package.json` declares the `drive` module, Mail actions, search and settings in
  `otter.contributes`. It runs on desktop, web and Otter Agents for iPhone.
  Drive's API answers otter.otterware.app and the dev server on port 5833 cross-origin
  with a bearer token, never cookies. A worktree's dev server on
  another port isn't allowed: run it with `PORT=5833` to try Drive. On localhost, previews from
  Drive's content host (pages, PDFs, videos, images) and thumbnails don't load: that host is
  same-site with otter.otterware.app only (its content cookie and resource policy). Lists,
  text, tables, sharing, settings and editing work.
- `core/index.ts` exports the `otterDrive:*` operations typed by `shared/operations.ts`.
  Activation scopes account cleanup to the backend. The enabled package listens for Drive changes. `core/drive.ts`
  re-exports the operations' implementations from the following files in `core/`.
  - `account.ts` uses `serviceSession` from `@otter/core/extension-kit` to obtain and renew
    Drive's token through the relay. The platform's secrets hold the token and the ids of
    drives turned off on this device. When the Otter account changes, `accountChanged` clears
    the old session, memory cache (`cache.ts`) and saved data (`local.ts`).
  - `transport.ts` makes authenticated requests. `folders.ts` lists drives and folders
    (`/api/v1/folders`). Its `reachable` check and `access.ts` guard document access when a
    drive is off. `lists.ts` lists documents by folder (`x-otterdrive-folder`) and Shared
    with me (`/api/v1/shared`). `search.ts` searches a list of documents in enabled drives,
    refreshed at most once a minute.
  - `publish.ts` prepares mail for upload. `upload.ts` uses
    `packages/shared/src/drive-upload.ts` to upload parts and publish a version. If a new
    document fails to publish, cleanup can only delete an unpublished draft. For an existing
    document, `expectedCurrentVersion` guards against intervening edits. `edit.ts` writes
    text, CSV/TSV or Excel (through `@e965/xlsx`) in the document's own format and carries
    a site's other files forward through `baseVersion`. `changes.ts` promotes an earlier
    version, renames, archives, moves or deletes documents, and updates folders.
  - `preview.ts` and `prefetch.ts` handle previews and offline reading. `download.ts` fetches
    thumbnails where same-site access fails and saves files or zipped sites with `userFiles.save`.
  - `sharing.ts` manages access (`/sharing`, `/sharing/people`, `/sharing/link`), suggestions
    (`/people`) and the current user (`/me`). `links.ts` resolves a document by folder and
    slug, and accepts `/s/<token>` links through `POST /links/<token>`.
  - `management.ts` manages shared drives, members and ownership (`/members`, `/owner`),
    storage (`/storage`) and API keys (`/api/auth/api-key/*`). These settings stay available
    when a drive is turned off.
- `ui/index.tsx` contributes the workspace, message actions, search, dialogs and Settings.
  In `ui/`, `workspace.tsx` assembles the sidebar and overview, `document.tsx` opens a
  document and `editor.tsx` edits text and grids. `actions.ts` defines the document and
  folder actions for `action-menu.tsx` and `action-dialogs.tsx`. `share.tsx` handles sharing.
  `search.ts` supplies ⌘K results and Drive links in mail through `paletteSearch` and
  `bodyLinks`. `dialogs.tsx` handles “Save to Otter Drive…”. `settings.tsx`,
  `drive-settings.tsx` and `agent-settings.tsx` own Settings. The marks are `glyph.tsx`
  from the Otterware production kit and `drive-mark.tsx` for individual drives.
- `shared/`: what the web's `ui/` and Otter Agents for iPhone both use, drawing nothing: `api.ts`
  (only `otterDrive:*` calls, through `@otter/client`), `hooks.ts` (TanStack Query: status,
  folders, a place's documents), `documents.ts` (kinds, filters and sort, what a
  document or folder lets you do, previews) and `table.ts`.

Documents show as Otter Drive shows them (`documentKind` in `core/preview.ts`, Drive's own rule):
Markdown, text, CSV/TSV and Excel workbooks (parsed in core with `@e965/xlsx`, as Drive does)
come back as text and rows, the tables windowed with TanStack Virtual; videos, images and
everything else (pages, sites of several files, PDFs, audio) load from Drive's preview URL on
`usercontent.otterware.app`, which opens a content session for that version (a cookie) and
streams the files, with ranges for video. That host is on the web app's site; the desktop
window isn't, so its session (`apps/otter-desktop/src/services/drive-content.ts`) lets the cookie go
cross-site and drops Drive's same-site resource policy for that host only, and the main window
lets frames load there rather than opening them in the browser. The app's CSP allows it in
`frame-src`.

## App entry points

Run `pnpm extensions:sync` to regenerate the backend lists in
`apps/otter-desktop/src/extensions.ts`, `apps/otter-web/src/web/extensions.ts` and
`apps/otter-agents-mobile/src/extensions.ts`. The renderer reads the UI list in
`apps/otter-web/src/main/extensions/builtins.ts` through the adjacent `registry.ts`.
`apps/otter-web/src/web/bridge.ts` starts the file picker in the tab that requested an upload.

`apps/otter-server/src/account-routes.ts` handles `POST /v1/drive/session`. Drive's
`suite-session` endpoint verifies the Otter session with Otter Accounts through
`packages/shared/src/accounts-session.ts`. The app needs no OAuth secret.

Otter Agents for iPhone loads Drive through `apps/otter-agents-mobile/src/core.ts` and draws it
from `extensions/otter-drive/mobile/` in its Drive tab (routes in `src/app/(tabs)/(drive)/`) and
Settings page (`settings/drive`). `Platform.files.uri` locates saved files. Images and PDFs (up to
50 MB) are downloaded once per version and kept (`otter-drive/files`, 500 MB at most), by account
and folder: reopened while that drive is on, they show with nothing asked of Drive. Pages and sites load in a web view on Drive's content host,
from the link their list came with while it's good (`preview=true`), else Drive's. Videos play in
the system's player (`expo-video`), streamed in ranges from Drive's `/content` with the Drive
session (`otterDrive:stream`); not cached, as the player's cache would keep the session on disk. Thumbnails load directly, else through
core. As a folder's list comes in, its newest small documents (text, tables, images, PDFs) are
kept ahead (`otterDrive:prefetch`), so they open at once, offline too.

Every app keeps up with changes made elsewhere (another device, someone sharing, an agent
publishing): after a write, Drive tells the relay which Otter accounts can see what changed
(`/push/drive` in `apps/otter-server/src/push-routes.ts`, signed with Drive's key). The relay
sends `drive` to their devices. `onDriveChange` in `packages/runtime/src/identity/otter-account.ts`
also fires when the relay connects. The extension invalidates its cache and tells the screens
to refresh through `otterDrive:changed`.

## Removing Otter Drive

Delete `extensions/otter-drive`, Otter Agents' `src/drive/`, its routes, Settings row and recents.
Remove the extension dependencies and run `pnpm extensions:sync`. Remove the web upload
picker branches, desktop content integration, relay and fake session routes, Drive push wiring,
this page and its section in `docs/features.md`. The device's saved session and hidden drive
ids remain unused in secrets under `otter-drive` and `otter-drive-hidden`.
