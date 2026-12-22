# Runbook

How each part of Otter gets from `main` to people, what to check, and what to do when it
breaks. The details behind each step are in `docs/release.md`, `apps/otter-server/README.md` and
`apps/otter-mail-mobile/README.md`.

| Part                                            | Ships                                  | You do                 |
| ----------------------------------------------- | -------------------------------------- | ---------------------- |
| The servers: relay, accounts, Drive, Accounting | every 6h + on demand, when one changed | nothing                |
| Website                                         | on merge to `main`                     | nothing                |
| Drive CLI                                       | version bump on `main`                 | bump `package.json`    |
| Mac, Linux, web                                 | every 6h + on demand, when it changed  | promote a nightly      |
| Otter Mail                                      | every 6h + on demand, when it changed  | TestFlight / App Store |
| Otter Agents                                    | every 6h + on demand, when it changed  | TestFlight             |

## One Release workflow

Every app ships through **Release** (`.github/workflows/release.yml`). It runs every 6 hours
(UTC) and on demand (`gh workflow run release.yml`); its first job, "What to release", works out
which apps have unreleased changes on `main` (`scripts/release-plan.ts`) and says so in the
run's summary; only those apps' jobs run (and a run with nothing new is a ~10s no-op).

| A change to                                                                                                                                                                                             | Ships                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| anything but the iPhone apps, `apps/otter-drive-server`, `apps/otter-drive-cli`, `apps/website`, `apps/otter-server`, `apps/otter-accounts-server`, `skills`, `docs`, `changelog`, `.github`, `.agents` | Mac, Linux and web      |
| `apps/otter-mail-mobile` and what it bundles                                                                                                                                                            | Otter Mail for iPhone   |
| `apps/otter-agents-mobile` and its shared packages                                                                                                                                                      | Otter Agents for iPhone |
| a server, or a package one is built from                                                                                                                                                                | The servers             |

Run it by hand (Actions → **Release** → Run workflow, or `gh workflow run release.yml`) and it
ships whatever `main` has that an app's last release doesn't: the way to finish a release that
failed, or was cancelled. Its inputs, when you want something else:

- `channel=stable`: promote the latest nightly of the Mac, Linux and web app.
- `apps`: `desktop`, `iphone`, `agents`, `servers` or `all` release those now, whatever changed.
- `bump` (`patch`, `minor`, `major`) and `version` (an exact one): the iPhone apps' version;
  `version` is also a stable release's.

## The servers

A merge to `main` changes nothing for anyone. The relay, the accounts server, Drive and Accounting
go out with a release: its job "Deploy the servers" runs after the checks and before anything that
talks to them ships, so no app gets ahead of its servers. There is one of each, shared by nightly
and stable: stable installs get a server change with the nightly, so servers keep working with older apps.
A stable release deploys none, since a nightly already did.

- **How:** the job moves the `deployed` branch to the release's commit. Cloudflare Workers Builds
  deploys that branch (all four Workers, D1 migrations first) with credentials that stay in
  Cloudflare. Once all four run it, the job moves the `servers-live` tag, which the next release compares with.
  Never push to `deployed` by hand.
- **Now, on their own** (an urgent fix): `gh workflow run release.yml -f apps=servers`.
- **When one fails:** nothing that needs it ships, and the next release tries again. Its log is in
  the commit's checks ("Workers Builds: …"). Retry it in Cloudflare, then rerun the job, or merge a fix.
- **Check:** Cloudflare → Workers → the worker → Deployments. The relay smoke test (Actions → Relay smoke test) runs every 6 hours;
  run it by hand after a risky relay change.
- **Roll back:** Cloudflare → the worker → Deployments → pick the last good one → Rollback. Then
  revert on `main` so the next deploy doesn't bring it back. Migrations don't roll back: fix
  forward.

## Mac, Linux and web app

1. Every 6 hours (or on demand with `gh workflow run release.yml`), if `main` has unreleased
   changes for the desktop/web app, a nightly is published automatically. A newer nightly
   cancels an older one still checking or building, and one already publishing finishes. For a
   nightly now, whatever changed: Actions → **Release** → `apps=desktop`
   (`gh workflow run release.yml -f apps=desktop`).
2. For stable: run **Release** with `channel=stable`
   (`gh workflow run release.yml -f channel=stable`). It promotes the latest published nightly
   commit and its previewed stable version; an optional `version` overrides that version.
3. Both build the Apple Silicon DMG + ZIP and Linux .debs (x64, arm64). Nightlies are GitHub
   prereleases; only stable changes GitHub's latest release and bumps package versions on main.
4. Settings → General selects Stable or Nightly on this computer. Installed apps update
   themselves ("Restart to update" at the foot of the left rail), and their icon follows the installed build.
5. The same run deploys the web app: a nightly once its checks pass, beside the desktop builds
   (job "Deploy the web app (nightly)"), to the `otter-mail-site-nightly` Worker; stable after
   the GitHub Release (job "Deploy the web app") to `otter-mail-site` (otter.otterware.app). Both answer at otter.otterware.app, so they share the browser's cache
   and sign-in; Settings → General there sets a cookie that has the stable Worker hand requests
   to the nightly one. Open tabs check `version.json` and offer "Reload to update". It needs the
   `CLOUDFLARE_API_TOKEN` secret and `CLOUDFLARE_ACCOUNT_ID` variable. Roll back: Cloudflare →
   the Worker → Deployments → Rollback.

A changelog note is not part of a release. When you want one, it can land on `main` before or
after (`changelog/<version>.md`, the `write-changelog` skill); the site shows it once that version
is out, and the GitHub Release carries it too, above the generated notes (the Release workflow adds
it, or the Changelog notes workflow once it lands after the release).

- **Check:** the run is green and its log says "macOS signing and notarization enabled." (not
  "Building UNSIGNED").
- **Bad release:** publish a fixed nightly, then promote it to stable. To stop a stable release
  spreading first, edit the GitHub Release and untick "Set as the latest release".
- **Signing fails:** the secrets are `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY`,
  `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` (see `docs/release.md`). The Developer ID certificate
  runs until 2031.

## Otter Mail (iPhone)

The Expo app `apps/otter-mail-mobile`, released on its own, with its own version (`ios-vX.Y.Z` tags),
only when it or what it bundles (the shared packages, the Translation extension) has changed. A
Mac release doesn't need one.

1. Every 6 hours (or on demand with `gh workflow run release.yml`), if `main` has unreleased
   changes to the Expo app or its dependencies, it ships: as an over-the-air update when its
   native code is the last build's ("Otter Mail update", a minute; phones run it from their next
   launch), else as a patch build (the "Otter Mail for iPhone" job). The run's summary says
   which and why. For a forced build, minor or major version: Actions → **Release** → Run
   workflow → `apps=iphone` and `patch`, `minor` or `major` (or
   `gh workflow run release.yml -f apps=iphone -f bump=minor`). It
   generates the native project from `main`, builds it on GitHub's `xcode-27` runner
   (`scripts/release-ios.ts`) and uploads it, then tags the commit and bumps the version on
   `main`.
   The same from this Mac, if GitHub is down: `pnpm release:ios` (needs Xcode 27 and
   `~/.otter/signing`).
2. Apple processes it (10–30 min). The internal group **Otter team** gets it automatically.
3. External testers: App Store Connect → Otter Mail: Calm Email → TestFlight → **Testers** →
   Builds → + → pick the build. The first build of a new version goes through Beta App Review
   (about a day); later builds of that version don't. Public link:
   https://testflight.apple.com/join/KPpsSdgX
4. App Store (when a build is good): Distribution → the version → pick the build → **Submit for
   Review** (about a day), then release it.

- **Check:** App Store Connect → TestFlight shows the build as "Ready to Test" (or "Ready to
  Submit" for external groups).
- **Bad build:** TestFlight → the build → Expire Build. On the App Store there's no rollback: submit
  a fixed build (you can ask for an expedited review).
- **Check the run:** green, and nothing is tagged or bumped unless the upload succeeded, so a
  failed run can simply be run again.
- **Upload refused:** the error names the problem (icon, version already used, signing). The
  Apple Distribution certificate and the "Otter Mail App Store" profile expire 2027-09-29: make a
  new certificate in the developer portal, regenerate the profile with it, and update the
  `IOS_DISTRIBUTION_P12`, `IOS_DISTRIBUTION_P12_PASSWORD` and `IOS_PROVISIONING_PROFILE` secrets
  (and this Mac's keychain, for `pnpm release:ios`).
- TestFlight builds expire after 90 days.

## Otter Agents (iPhone)

The second iPhone app, released the same way with its own version (`ios-agents-vX.Y.Z` tags).

1. Every 6 hours (or on demand with `gh workflow run release.yml`), if `main` has unreleased
   changes to `apps/otter-agents-mobile` or one of its release dependencies, it ships: as an
   over-the-air update when its native code is the last build's ("Otter Agents update", a
   minute; phones run it from their next launch), else as a build (the "Otter Agents for
   iPhone" job). The run's summary says which and why. To force a build by hand:
   `gh workflow run release.yml -f apps=agents -f bump=minor`. From this Mac:
   `pnpm release:ios:agents`.
2. Apple processes it (10–30 min). The internal group **Nightly (Internal)** gets it
   automatically. It is in TestFlight only: App Store Connect → Otter Agents (ID 6833242723).

- **Upload refused, signing:** its profile is "Otter Agents App Store", the
  `IOS_AGENTS_PROVISIONING_PROFILE` secret. It uses Otter Mail's Apple Distribution certificate
  and expires with it (2027-09-29): regenerate both profiles together.

## iPhone APNs signing and transport

Before enabling push, apply the relay D1 migrations and configure the APNs team/key/private-key
Worker secrets. Use application topics `dev.otterware.mail.dev` (sandbox) and
`dev.otterware.mail` (production), with matching signed APS environments. Provision the app and
its embedded notification extension with App Groups/Keychain Sharing. Release signing also
needs `IOS_NOTIFICATION_PROVISIONING_PROFILE` and a regenerated main profile; see
[Apple setup](../apps/otter-mail-mobile/README.md#apple-setup-and-verification) and
[relay APNs configuration](../apps/otter-server/README.md#verified-iphone-apns).

Check live sandbox arrival on a provisioned iPhone and production in TestFlight, using a test
mailbox. Connect background notifications, open/sync, then background the app, send new mail, verify the sender and
preview and tap to the correct mailbox/thread. Check light/dark, two mailboxes, Inbox/All/Off,
label/read changes, locked device after first unlock, offline/timeout fallback, token
rotation, remote session revocation and unlink. Simulator injection only checks local payload/
tap flow; it cannot prove live APNs or extension network delivery. No exact badge is sent.
The server verifies arrivals and renews provider watches with the explicitly connected grant;
read/label changes alone do not generate alerts. The ordinary extension cannot suppress an
already submitted alert, so failed phone enrichment can leave the relevant new-mail fallback.
Without a server connection, Gmail watches still rely on a device renewing within seven days.
See [verified background notifications](#verified-background-notifications) for grant setup and checks.

## Accounts and access

- **Apple:** team 838JVGY7W4 (chris.kafrouni@gmail.com, Account Holder). App Store Connect app 6817249947.
- **Google Cloud:** project `otterware`. Until Gmail access is verified, only accounts listed as
  test users (Google Auth Platform → Audience, 100 max) can sign in. See
  `docs/google-verification.md`.
- **Cloudflare:** the `otter-mail-relay`, `otter-accounts`, `otterware` (Drive), `otterware-site`
  (`apps/website`) and `otter-mail-site` (`apps/otter-web-server/`) workers.
- **Back up `~/.otter/signing`** (a password manager works). Losing it means new
  certificates and keys from Apple's portals.

## Verified background notifications

Before merging a notification-service change, confirm the dedicated
`NOTIFICATION_CREDENTIAL_SECRET` and separate Outlook notification app ID/secret are configured
on `otter-mail-relay`. Use `pnpm dlx cf@latest auth whoami` first; `cf` and Wrangler have separate
logins. Preserve the existing Workers Builds deployment script: it applies D1 migrations first,
including the notification credential/authorization tables and the NotificationMailbox DO binding.
See [provider configuration](../apps/otter-server/README.md#provider-grant-configuration).

After deployment, connect a dedicated demo mailbox using the app's limited consent. Verify that
full-mail grants are rejected, status becomes ready, and read/label-only events do not submit
APNs. Exercise Off / Inbox / All, a read during coalescing, mixed inbox/non-inbox arrivals, unlink,
remote session revocation, token rotation and reconnect. Test Google/Microsoft expiry and IMAP
UIDVALIDITY/copy behavior. Use only the demo fixtures for mail; never log credentials or fetch
private users' mail to diagnose push. D1 holds encrypted credentials and routing/cursors, not mail.

Check signed iPhone delivery and taps while locked after first unlock. Generic text must describe
confirmed new mail; offline/timeout/expired phone credentials can prevent preview enrichment.
Simulator injection checks local presentation/tap flow, not live APNs or extension networking.
The app list cache still synchronizes from the provider; alert enrichment is not a whole-inbox
background sync. APNs is best effort and cannot recall an already submitted alert.

A stopped connection appears in Settings → Accounts → Background notifications. `reauthorize`
needs user consent/password again; `retry` backs off transient failures. Check OAuth client-secret
expiry, registered redirect URLs, server granted scopes and subscription renewal when investigating.
Setup reports an error if the provider consent succeeds but watcher startup rejects its grant.
The relay logs safe reason codes (`scope_missing`, `scope_rejected`, `grant_revoked`,
`provider_authorization`, `provider_temporary`, `connection_changed`) without tokens or provider
response bodies. Gmail quota-related HTTP 403 responses (`rateLimitExceeded`) retry with backoff instead
of requesting reauthorization; new deliveries wait for that retry rather than calling Gmail again.
Do not solve an enrichment problem by adding a server mail cache or proxy. Disconnecting deletes
that account/mailbox's credential and delivery state. If a provider cannot be reached, preserve its
cursor and avoid submitting speculative alerts.
