# Todoist feature boundary

Todoist is optional and device-local. It does not own mailbox sync, mail storage, Otter account
preferences, or relay data. Removing it requires no mail database migration. Todoist requests start when the user connects or opens its task features. Email data is sent
only when the user explicitly creates an email task (title, entered notes and conversation link).

## Owned modules

Todoist is a built-in extension: the `extensions/todoist` package (`@otter/extension-todoist`).

- `package.json`: its manifest (`otter`) and dependencies.
- `shared/operations.ts` defines `TodoistCalls`, the contract between `core/operations.ts`
  and `ui/api.ts`. `core/index.ts` exports the manifest and the Effect operations.
- `core/todoist.ts` and `core/todoist-auth.ts` cover the API, safe mutation retries, PKCE and
  token refresh. Mail access is limited to validating the chosen email and building its link.
  There are no scheduled Todoist background jobs.
- `ui/`: `index.tsx` is what it contributes (the "Add to Todoist" message action, ⌘K's "Browse
  Todoist tasks", its dialogs, its page in Settings → Accounts); `api.ts` sends only
  `todoist:*` IPC calls.
- `packages/contracts/src/todoist.ts` and the `./todoist` package export: input schemas and types.
- `apps/otter-desktop/src/services/todoist-oauth.ts` and its test: temporary loopback callback.
- `apps/otter-web/src/web/todoist-auth.ts`, `todoist-callback.ts`, and
  `apps/otter-web/todoist-callback/`: browser popup and dedicated callback page.
- `packages/core/src/fake/todoist.ts` stores made-up tasks on the device. The shared fetch
  dispatcher in `packages/core/src/fake/gmail.ts` routes Todoist requests to it.

## App entry points

`pnpm extensions:sync` generates the backend lists in `apps/otter-desktop/src/extensions.ts`
and `apps/otter-web/src/web/extensions.ts` and the renderer list in
`apps/otter-web/src/main/extensions/builtins.ts`. Settings reads the UI contribution through
`apps/otter-web/src/main/extensions/registry.ts`.

The desktop and web platforms implement `Platform.todoistSignIn`. In `apps/otter-web/src/web/`,
`bridge.ts` opens the popup during the user's click. `platform.ts` routes `todoistSignIn`
requests from the worker back to the originating tab using the contract in `protocol.ts`.
`backend.ts` prevents an interrupted sign-in from replaying after worker failover.

The web build's `todoist-callback` input and `apps/otter-web-server/scripts/build.ts` copy rule ship the OAuth
callback. The feature adds no relay endpoints, OAuth secrets in the build, or iPhone code.

## Removing Todoist

Turning it off on its page in Settings → Accounts hides it. To remove it from the code:

1. Delete `extensions/todoist` and remove its dependency from `apps/otter-desktop` and
   `apps/otter-web`. Run `pnpm extensions:sync`. Remove its Settings search item and keywords
   in `apps/otter-web/src/main/settings/settings-catalog.ts`.
2. Remove the contract file and package export.
3. Remove `Platform.todoistSignIn`, both platform implementations, the desktop OAuth service/test,
   the web `todoistSignIn` request and popup routing, and the `todoist:signIn` failover guard.
4. Remove the callback page/script, its Vite build input, and the site copy rule.
5. Remove the fake service and its demo-fetch dispatch, plus Todoist's feature matrix section.
6. Run `rg -n -i todoist apps packages extensions scripts docs` to check for remaining wiring. Run
   typecheck, lint, formatting, tests and a demo mailbox smoke test; build the site so a stale
   callback asset cannot mask a missing build reference.

## Stored state and external access

Production credentials use only three secret-store keys: `todoist-token`, `todoist-oauth`,
`todoist-client`. Normal Disconnect deletes the first two; the last caches public client
registration metadata. For complete removal, delete all three through `Platform.secrets.delete`
in a one-time cleanup before removing the feature (or leave these inert values until the
profile is cleared). Do not remove the shared secrets file or encryption key.

Demo state uses only `demo-todoist.json`. It is safe to remove that file independently of mail.
Query-cache keys and events are prefixed `todoist`; they are in-memory only. API tasks are not
copied into the mail database or synchronized through the relay.

Disconnect/removal does not delete users' tasks or revoke the authorization in Todoist itself.
Users can revoke Otter from Todoist's integration settings. Existing task links continue to
open conversations through the normal mail route after the feature is removed.
