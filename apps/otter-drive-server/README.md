# Otter Drive

Otter Drive is a personal and shared drive for documents, for people and agents: a TanStack Start
web app and versioned REST API on Cloudflare Workers at https://drive.otterware.app, immutable
artifact versioning, and the `otterdrive` CLI.

## Where code lives

- `apps/otter-drive-server` (`@otter/otter-drive-server`): the web app and API, a Cloudflare Worker (this README).
- `apps/otter-drive-cli` (`otterdrive`): the installable Node.js CLI, with browser/device login and JSON output.
- `packages/contracts/src/drive.ts` (`@otter/contracts/drive`): the Effect Schema request and response
  schemas both clients share. Every public API schema lives there.
- `skills/otterdrive`: the agent skill for the CLI.
- Cloudflare D1: users, sessions, recursive folders, shared drive invitations, API keys, artifact
  metadata, versions, uploads and audit events. Private Cloudflare R2 (or a drive owner's own
  bucket): immutable artifact file bodies.
- Better Auth: sign-in through the shared Otter identity (Otter Accounts), device authorization,
  and hashed personal API keys.

Uploaded HTML is served from `usercontent.otterware.app`, not the authenticated application
origin. Short-lived, version-scoped grants protect the private objects and keep executable content
away from application cookies.

### The web app (`src/`)

Laid out like Otter in a browser tab (the content panel fills the page beside the rail, rounded
only against it), with no hover or state transitions: everything changes instantly. Styled like
Otter (its design tokens, in `styles.css`):

- `ui/`: primitives in Otter's style (button, menu, dialog, select, input, field, tooltip, toast,
  empty state), on Base UI.
- `main/`: the app. `home-view.tsx` is the window (drive rail, list, main pane; a sidebar only for
  Settings). Folders are navigated in the list itself: breadcrumbs with the open folder's menu, Up
  (⌥↑), folder rows, and filter chips (`drive/list-filters.tsx`). `drive/` holds documents (list,
  viewer, editor, palette, dialogs); `settings/` the Settings panes: Account (yours), then each of
  your drives with its own pages (General, Members, Storage; picking one opens that drive);
  `keybindings/` the shortcuts; `auth/` the sign-in pages' shell; `folders.ts` the drives,
  recursive folders, the open folder and Shared with me. `drive/share-dialog.tsx` is the Share
  dialog for folders, documents and shared drive members.
- `routes/`: thin TanStack Router files. Signed-in pages are children of the pathless `_app`
  layout, which keeps the window mounted and holds the list's URL state (view, kind, search,
  sort).
- `server/`: the Worker's API, auth and content serving.
  - Access (`server/folders.ts` `folderAccess`, `server/access.ts`): a folder's role comes from
    owning or belonging to its drive, or from sharing on it or a folder above it; a document adds
    its own sharing. Documents shared on their own are addressed by id (no folder header). Write
    checks use the document's role (`onDocument` in `server/artifacts/records.ts`), independent
    of the folder a request names. `server/sharing.ts` holds the sharing API.
  - Storage (`server/storage/`): never touch `env.ARTIFACTS` directly. Read and write bytes
    through `storageFor(env, row.storage_backend_id)` (or `storageResolver` across many files);
    new uploads go to `uploadStorageId(env, folderId)`. Each file row keeps the storage it was
    written to; `server/storage-backends.ts` is the drive owner's API.

### Rules

- Artifact files and published versions are immutable. Updates always create a version.
- Raw uploaded content must be served from a cookie-isolated origin.
- Never expose Cloudflare, D1, R2, OAuth or Better Auth secrets to the CLI.
- Merging to `main` applies D1 migrations, then deploys. Write each migration to work with the
  Worker that's live (expand now, contract in a later release).

## Local development

From the repository root:

```bash
pnpm install
cp apps/otter-drive-server/.dev.vars.example apps/otter-drive-server/.dev.vars
pnpm --filter @otter/otter-drive-server db:migrate:local
pnpm --filter @otter/otter-drive-server dev
```

The development server runs at `http://localhost:3000`. There is no public administrator
bootstrap: the deployment operator seeds the initial account directly into D1. Every verified
Otter identity can create a personal drive. Shared drives grant access only to their invited
members. Sign-in uses the shared Otter identity; Drive does not accept passwords.

Verify:

```bash
vp run --filter @otter/otter-drive-server typecheck
vp run --filter @otter/otter-drive-server test
vp run --filter @otter/otter-drive-server build
vp run --filter otterdrive typecheck
vp run --filter otterdrive test
vp run --filter otterdrive build
vp run --filter @otter/contracts test
pnpm lint
pnpm fmt
```

## Install the CLI

With Node.js 24 LTS installed:

```bash
npm install --global otterdrive
otterdrive --version
```

To build and install from a checkout instead:

```bash
pnpm install --frozen-lockfile
vp run --filter otterdrive build
npm install --global ./apps/otter-drive-cli
otterdrive --help
```

## Install the agent skill

The repository includes the `otterdrive` skill (`skills/otterdrive`) for Codex, Claude Code,
OpenClaw, Hermes and other agents supported by skills.sh:

```bash
npx skills@latest add otterware-app/otter --skill otterdrive
```

The installer detects available agents and lets you select the targets; add `--agent codex --yes`
to install for Codex without prompts. From a local clone, use
`npx skills@latest add . --skill otterdrive`. The skill teaches agents to inspect before mutating,
publish curated output directories, protect credentials, and push immutable versions with
concurrency checks.

Authenticate a human-controlled machine with the browser device flow:

```bash
otterdrive auth login --url https://drive.otterware.app
otterdrive auth status
otterdrive folders list
otterdrive folders use <folder-id>
```

For an unattended agent, create a personal key in the web settings and provide it through the
environment rather than placing it in a prompt:

```bash
export OTTERDRIVE_TOKEN='otw_...'
otterdrive artifacts list
```

Device login and personal API keys follow the user’s current drive access. Keys migrated from
organizations retain a scope restricting them to that drive and its descendants.

## Publish the CLI

The CLI is published through npm trusted publishing; the repository stores no npm token.

1. Bump the CLI's version in a pull request and merge it:

   ```bash
   pnpm --dir apps/otter-drive-cli version patch --no-git-tag-version
   ```

2. On `main`, the `Publish CLI to npm` workflow (`.github/workflows/publish-otterdrive-cli.yml`)
   publishes a version not yet on npm, with provenance, and creates the `otterdrive-v<version>`
   GitHub release. Run it by hand to retry a failed publish:

   ```bash
   gh workflow run publish-otterdrive-cli.yml --ref main
   ```

3. Verify the registry version:

   ```bash
   npm view otterdrive version
   ```

The npm trusted publisher for `otterdrive` must name organization `otterware-app`, repository
`otter` and workflow `publish-otterdrive-cli.yml`.

## Artifact commands

```bash
# Create an artifact and immutable version 1
otterdrive artifacts create ./dist \
  --slug product-demo \
  --title "Product demo" \
  --description "Interactive prototype" \
  --label "Initial version"

# Publish version 2, failing if another actor already published a version
otterdrive artifacts push product-demo ./dist \
  --label "Added mobile layout" \
  --if-version 1

otterdrive artifacts list
otterdrive artifacts show product-demo
otterdrive artifacts versions product-demo
otterdrive artifacts files product-demo --version 2
otterdrive artifacts read product-demo index.html --version 2
otterdrive artifacts pull product-demo ./download --version 2
otterdrive artifacts promote product-demo --version 1
otterdrive artifacts move product-demo destination-team
otterdrive artifacts archive product-demo
otterdrive artifacts restore product-demo
```

Every command supports `--json` at the root for automation. Configuration is stored with mode
`0600` under `${XDG_CONFIG_HOME:-~/.config}/otterdrive/config.json`. `OTTERDRIVE_TOKEN`,
`OTTERDRIVE_URL`, `OTTERDRIVE_PROFILE` and `OTTERDRIVE_ORGANIZATION` override stored values.

## Cloudflare setup

R2 must first be enabled in the Cloudflare dashboard. Then create the resources:

```bash
cd apps/otter-drive-server
pnpm exec wrangler d1 create otterware
pnpm exec wrangler r2 bucket create otterware-artifacts
```

Replace the placeholder `database_id` in `apps/otter-drive-server/wrangler.jsonc` with the D1 ID printed by Wrangler.

Configure production secrets:

```bash
pnpm exec wrangler secret put BETTER_AUTH_SECRET
pnpm exec wrangler secret put CONTENT_SIGNING_KEY
```

Drive uses the existing Otter identity provider. `OTTER_AUTH_URL` in `wrangler.jsonc` points to
`https://accounts.otterware.app/v1/auth`. Its first-party client is `otter-drive`, with the exact
callback `https://drive.otterware.app/api/auth/callback/otter`, S256 PKCE, and no client secret.
No Google credentials or email delivery service are needed in Drive.

Apply migrations, and verify the administrator's existing Otter subject through the identity
service before seeding. The subject is an immutable user ID, not an email. `admin:seed` finds the
account by `ADMIN_EMAIL`, which it reads only from its own environment: set it privately in your
shell and never commit it. The Worker doesn't know it, and gives no one the role by email:

```bash
pnpm --filter @otter/otter-drive-server admin:seed -- --remote --otter-subject VERIFIED_OTTER_USER_ID --name "Administrator"
```

For an existing account, add `--link-existing` after verifying ownership of both accounts.
This gives it the administrator role, changes the Drive user ID to the canonical Mail subject, transfers all ownership and attribution, preserves sessions and API key hashes, and removes the old password identity. Automatic account
linking by matching emails is disabled. Register the existing user in Otter Accounts' `identity_apps`
with `app_id = 'otter-drive'` before enabling the integration.

Shared account deletion is available from Settings → Account → Manage account. It requires
deleting personal documents and transferring or deleting owned shared drives first. Drive removes the user’s sessions, memberships and API keys; documents in other people’s shared drives remain. Revoking the central Accounts browser session
also ends its associated Drive browser session through signed OIDC back-channel logout. Drive
CLI sessions remain independent; shared account deletion ends those too.

For local sign-in, use a local identity service and set `OTTER_AUTH_URL` in `.dev.vars`.
Set `MAIL_AUTH_URL` and `MAIL_URL` to the local relay and Mail website too when testing browser logout.
The login page automatically reuses an existing Accounts browser login. **Sign out of Otter**
in either Mail or Drive ends both app sessions and the Accounts session in this browser,
including sessions preserved from before the migration. Exact-origin POST forms visit each
cookie owner; a failed step stops the flow. Other browsers, native devices, CLI sessions and
API keys remain signed in.
Register the local callback in its local OAuth client. Do not add localhost or wildcard callbacks
to the production client. `src/server/identity.test.ts` tests the real auth library and migrations
against SQLite and a local mock OIDC issuer, including device login and API keys.

A release ships Drive ([the servers](../../docs/runbook.md#the-servers)), never a merge. Cloudflare
Workers Builds is connected to this repository (`otterware-app/otter`): when a release moves the
`deployed` branch, it builds, applies pending D1 migrations,
then deploys the Worker (it reports as the `Workers Builds: otterware` check on each
commit). If a migration fails, nothing is deployed and the live Worker keeps serving.
Pull request builds only upload preview versions; they never migrate.

Its settings live in the Cloudflare dashboard under Workers → otterware → Settings → Build:

- Build command: `pnpm --filter @otter/otter-drive-server build`
- Deploy command (`deployed`): `pnpm --filter @otter/otter-drive-server db:migrate:remote && pnpm --dir apps/otter-drive-server exec wrangler deploy`
- Version command (other branches): `pnpm --dir apps/otter-drive-server exec wrangler versions upload`
- Root directory: `/`
- API token: `collab build token`, which includes **Account → D1 → Edit** for migrations.

Migrations run just before the new Worker goes live, so each one must work with the
Worker already running: add tables, indexes and nullable columns freely; drop or rename
only in a later release, once no deployed code reads them.

`pnpm --filter @otter/otter-drive-server run deploy` builds and releases the same way from an authenticated checkout.

Attach `drive.otterware.app` and `usercontent.otterware.app` as Worker custom domains. The raw-content handlers reject production requests that do not arrive on the configured content hostname.

## Drives and sharing

Drives and sharing work like Google Drive:

- **My Drive.** Each person signs in with their existing Otter account and gets a private personal drive, always called My Drive. It is never shared as a whole; its folders and documents are.
- **Shared drives.** Create one with the + in the drive rail. Its owner manages members (Google email addresses, as viewers or editors) from the drive's Members button, its overview or Settings → Shared drive access. Members open everything in the drive, including future folders. Only the owner manages members or transfers ownership.
- **Sharing folders and documents.** Owners and editors share a folder, with everything inside it, or a single document from its menu, the viewer's Share button or a folder's overview. People are added by email as viewers or editors without joining the drive; access from a folder above shows as inherited. Anyone with access can see who else has it, and anyone can remove themselves.
- **Anyone with the link.** General access opens a folder or document to anyone with its `/s/<token>` link. Without signing in, they view it read-only (a folder's subfolders and documents too) and can download it. Signing in adds them as the link's role, viewer or editor; turning the link off removes everyone who joined that way and ends signed-out viewing.
- **Shared with me.** The rail's second place lists what other people shared directly with you, wherever it lives. A document shared on its own opens by its id from there.
- **Email.** Adding people can email them when `RESEND_API_KEY` and `EMAIL_FROM` are configured; otherwise the dialog says so and offers the link to send yourself.

The CLI shares too, with a user login: `otterdrive artifacts share|unshare|access|link`, the same commands under `folders`, and `otterdrive shared`. A folder's parent can be changed within the same drive in Settings → Drives and folders.

Migration `0007_sharing.sql` adds the `share` and `share_link` tables and renames every personal drive to My Drive; its URL slug, and so every document link, is unchanged.

Migration `0006_personal_folders.sql` converts the existing `chris` namespace to the personal drive and `zentio` to a shared drive, preserving IDs, slugs and R2 keys. Organizations are removed from the auth model and database. Existing document URLs and CLI credentials remain valid. The old organization header and list endpoint are read compatibility for installed CLIs; new clients use `folders` and `x-otterdrive-folder`.

## Customer-owned storage

A drive's owner can keep its documents in their own bucket (Settings →
Storage): Amazon S3, Google Cloud Storage (XML API with an HMAC key),
Azure Blob Storage (account key or SAS), Cloudflare R2, or any other
S3-compatible service. Drive writes, reads and deletes a test file before
connecting a bucket, and seals its credentials with AES-GCM under a key
derived from `STORAGE_CREDENTIALS_KEY` (or `BETTER_AUTH_SECRET` when that
isn't set), bound to the bucket's row. Credentials are never returned.

- Every file, and every thumbnail, records the storage it was written to
  (`storage_backend_id`; NULL is Otterware's R2). Choosing another storage
  for new uploads moves nothing, and editing a document copies the files it
  carries over into the new version's storage.
- A bucket can't be disconnected while it takes new uploads or holds files,
  and a drive can't be deleted while documents moved out of it are still in
  its storage.
- Bytes still flow through the Worker, which keeps uploads verified (size
  and SHA-256 metadata) and content on the isolated content origin.
- `src/server/storage/` holds the drivers (`r2.ts`, `s3.ts`, `azure.ts`) behind
  one `StorageDriver` interface. `drivers.test.ts` runs them against live
  servers when `STORAGE_TEST_S3` (e.g. SeaweedFS or MinIO) and
  `STORAGE_TEST_AZURE` (Azurite) are set.

## Production trust boundary

Artifact agents receive only Otter Drive device tokens or scoped API keys. They must not have Cloudflare API tokens, R2 credentials, production deployment credentials, or unreviewed access to the protected deployment branch.

Production deployment runs from Cloudflare Workers Builds on the `deployed` branch, which only the Release workflow moves.

## Production trust boundary

Artifact agents receive only Otter Drive device tokens or scoped API keys. They must not have Cloudflare API tokens, R2 credentials, production deployment credentials, or unreviewed access to the protected deployment branch.

Production deployment runs from Cloudflare Workers Builds on the `deployed` branch, which only the Release workflow moves.

## Legacy hosts and clients

Browser links on `app.otterware.dev`, `drive.otterware.dev` and `usercontent.otterware.dev`
redirect to their corresponding new host, keeping the path and query. Legacy app API requests are
served by the same Worker without a cross-origin redirect, so existing CLI bearer tokens and API
keys keep working.

CLI 0.1.5 and newer recognizes saved production URLs on both old app hosts. Profiles in
`~/.config/otterware/config.json` are copied to the `otterdrive` config directory on first use,
respecting `XDG_CONFIG_HOME`. `OTTERDRIVE_*` variables take precedence over the legacy
`OTTERWARE_*` ones. `otw_` API keys stay valid, and uploads exclude both `.otterdrive.json` and
`.otterware.json` metadata files.

The Worker name `otterware`, D1 database `otterware` and R2 bucket `otterware-artifacts` keep the
deployment identity and stored data.
