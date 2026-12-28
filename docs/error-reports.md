# Error reports

When something fails for someone, Sentry says what broke, where and for whom: the desktop app
(main, backend and window), the web app (page and backend worker), the relay, the site Worker
and both iPhone apps. Sentry's tracing says what's slow. Cloudflare's own logs (the relay's
`observability`) keep every relay request and the push pipeline's events; Sentry is where to
look first.

## What's sent, and what never is

The shared reporting policy lives in `packages/shared/src/error-reports.ts`.

- **Who**: the Otter account (`user.id`, `email`, `username`) when signed in, else the
  install's report id (`packages/runtime/src/support/error-reports.ts`, followed through
  `errorReports:changed`); the report id is also in the `install` context. The relay sets the
  user of each signed-in request. Search Sentry for `user.email:<address>`; Send feedback
  includes the report id (`install.reportId:<id>`).
- **Errors** include a `logger.error` line, a failed handler
  (`reportFailure` in `packages/runtime/src/support/operation-errors.ts`), uncaught exceptions,
  React's error boundaries, a Durable Object's request or alarm, an agent's failed turn or
  check (tags `agent`, `phase`),
  a mailbox that hasn't synced for 6 hours of failing awake time (`sync-health`), a challenge page in
  Otter's browser still loading after 30 seconds (a warning, as the site may be at fault; tags
  `vendor`, `kind`, `instrumented`: its site, address and page are never sent; the timeline
  stays on the device, in Browser Diagnostics, `extensions/browser/desktop/diagnostics.ts`). The same
  log message or named failure in the same group is sent at most once every ten minutes per process.
  Effect and the platform logger share that limit and deduplicate the same error object.
- **Breadcrumbs**, attached to the next error: our own `info`/`warn` log lines, routes,
  clicks, and the requests made.
- **Traces** cover page loads, navigation, app launches, handlers (`ipc.handler`), mail and
  calendar sync (`mail.sync`, `calendar.sync`), agent turns and scheduled runs (`agent.turn`,
  `agent.scheduled`), relay requests, watch renewals (`watch.renew`) and push delivery
  (`push.fanout`). We sample 5% of new traces and 1% of handler roots. Children inherit the
  sampling choice. Error reporting is independent of trace sampling.
- **Never**: screenshots, the view hierarchy or session replays: they show mail, which
  Google's Limited Use rules keep people from reading without the user's consent for it. Never
  native crash dumps (they hold memory, sign-in tokens with it), and never secrets: tokens
  become `[token]`, `Bearer`/`Basic` credentials, Graph's `$deltatoken`/`$skiptoken` and long
  opaque strings `[redacted]`, query strings (codes, searches) are cut, and requests' headers,
  cookies and bodies, the console and local variables are left out.
- **Never the user's files or words**: an agent's failed turn is reported by its code alone
  (`agent_error`, `http_500`), never the text after it; an error that names the user's files
  is a `UserError` (below); and a staged attachment's path (`assistant-attachments/[file]`) and
  the path a Node file error quotes are scrubbed.
- **Tags**: `scope`, a failed handler's `operation` (`gmail:sendMessage`), and for a handler that failed on a mailbox, `provider` (`gmail`, `imap`,
  `outlook`) and for IMAP `server` (a known provider's host or `other`). The channel is the
  `environment` (`stable`, `nightly`). What went wrong is a `status`, a `cause` (the innermost
  error's kind or system code, `SchemaError`, `ENOSPC`) and a `reason` from a fixed list: an
  `OperationFailed`'s (`FailureReason`) or an agent turn's (`session_missing`, `usage_limit`;
  `other` when its text matches none). Pass them as `logger.failure(scope, message, err, tags)`.

Settings → General → Support → **Send error reports** (on by default, per device; on the iPhone,
Otter Mail's Settings → Support) turns them off; reports from before the app knows the choice are
held, then sent or dropped.

## Logging so it's reported

- `logger.error(scope, message, err)`: someone should look at this. Pass the Error itself.
- `logger.error(scope, message, { level: "warning", tags })`: worth counting, but not a failure
  of ours; sent as a warning.
- `logger.failure(scope, message, err)`: something failed; a warning when it's the network's
  doing (offline, timed out, rate limited) or a mailbox is signed out, else an error.
- `logger.warn` / `logger.info`: context, sent only as breadcrumbs.
- `throw new UserError(message, reported?)` (core) for an error that names the user's own
  things (a file, a sheet): they see `message`; a report says `reported`, or, without it, the
  refusal is theirs to settle (too large, gone) and logs as info. An agent's turn that throws
  one ends with `refused: <message>` in the chat.

Use stable names for `Effect.fn` and `Effect.withSpan`. Keep arguments, addresses, message
text, filenames and credentials out of span names and log messages. Only operational
attributes such as provider, agent kind and HTTP status survive on Effect spans.

A tagged failure logged at info or warn adds a breadcrumb with its name and safe tags.
An error report is grouped by its `_tag`, scope, phase, provider, agent, status, reason and
cause, so a new problem opens its own issue. Reports contain that name, severity and selected
tags. The message, cause and other fields stay local. Signed-out, offline, timeout and
rate-limit failures are warnings. Account changes, cancelled operations and user refusals
are omitted. For an unexpected error that the caller handles, use
`Effect.withErrorReporting` before recovery. RPC already reports failures at the boundary.

## Effect and Sentry

`packages/shared/src/effect-reports.ts` installs the tracer, error reporter and logger in the
backend runtime and the relay. The platform starts its own SDK. A package export patch exposes
`@sentry/effect`'s standalone tracer so the native apps can use their SDK's core without
loading the browser or Node initializer. The server tracer gives independent backend jobs
their own traces. The reporter and logger use `reportLog` so errors and breadcrumbs go through
the same scrubbing, grouping and consent checks.

The desktop, web and Cloudflare packages share Sentry 11.29.0. Electron pins its dependencies,
so update its overrides together. Each Expo app resolves `@sentry/core` through the React Native
SDK in Metro. On upgrades, verify a single core in each bundle, then check the desktop and
Worker tests with their collecting transports.

With reporting enabled, the relay client adds `sentry-trace` and selected Sentry baggage
only to HTTPS requests to `relay.otterware.app` and `relay.mail.otterware.app`. Relay API
calls reject redirects. Automatic propagation to third parties is disabled. The relay checks
the Sentry organization before continuing a trace and forwards it to its two Durable Objects.

## Where it's wired

| Part    | Sends from                                                                 | Code                                                                  |
| ------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Desktop | main, for every process (Sentry's Electron IPC)                            | `apps/otter-desktop/src/error-reports.ts`, `backend.ts`, `preload.ts` |
| Web     | the page applies consent to scrubbed worker events and traces              | `apps/otter-web/src/main/error-reports.ts`, `src/web/worker-host.ts`  |
| Relay   | the Worker and its Durable Objects                                         | `apps/otter-server/src/error-reports.ts`                              |
| iPhone  | Otter Mail for iPhone, with the shared Effect layer and Settings › Support | `packages/mobile/src/error-reports.ts`                                |
| Agents  | Otter Agents for iPhone, with the shared Effect layer                      | `packages/mobile/src/error-reports.ts`                                |
| Site    | the site Worker                                                            | `apps/otter-web-server/src/worker.ts`                                 |

The relay logs its push pipeline as one JSON line per event (`apps/otter-server/src/log.ts`):
`push.received`, `push.fanout`, `mail.arrived`, `mail.check_failed`, `watch.renewed`,
`watch.failed`, `apns.sent`, `apns.failed`. Query them in Workers Logs. The relay smoke test
opens a "Relay smoke test failing" issue when a scheduled run fails and closes it once one
passes.

A build reports when its app has a DSN (`SENTRY_DSN` in `error-reports.ts`) and it's a
release; `OTTER_ERROR_REPORTS=1` lets a development build (`pnpm dev:fake`,
`pnpm dev:desktop`) report too, and `EXPO_PUBLIC_OTTER_ERROR_REPORTS=1` an iPhone one (Metro's
environment for `pnpm dev:mobile:mail`, `pnpm dev:mobile:agents`). A local relay never does.

## Setup

1. Sentry projects: `otter-mail-desktop` (Electron), `otter-mail-web` (React),
   `otter-mail-relay` (Cloudflare), `otter-site` (Cloudflare), `otter-mail-ios` and
   `otter-agents-ios` (React Native). Paste their DSNs into `SENTRY_DSN`. They're public: they
   ship in the apps.
2. Source maps, so stacks show our TypeScript: an auth token (scope `project:releases`) as
   `SENTRY_AUTH_TOKEN`, and the org slug as `SENTRY_ORG`:
   - GitHub: secret `SENTRY_AUTH_TOKEN`, variable `SENTRY_ORG` (the Release workflow).
   - The relay's: the Release workflow's servers job, with the same two (see apps/otter-server's README).
   - The web app's deploy (`apps/otter-web-server/scripts/build.ts`, in the Release workflow) uses the same two;
     `scripts/upload-sourcemaps.ts` skips the upload without them.
   - The iPhone apps' source maps and dSYMs (`otter-mail-ios`, `otter-agents-ios`): the Release
     workflow's iPhone job uploads them with the same secret and variable (`scripts/release-ios.ts`,
     and the Sentry Expo plugin's build phases).
3. In each project's settings: keep the server-side data scrubber on for secrets, as a second
   net.
4. Alerts: the default "new issue" alert is enough to start.
5. Resolving with fixes: Sentry's GitHub integration (Settings › Integrations) with this
   repository added. The Release workflow's `sentry_release` job then creates each version's
   release (`otter-mail@<version>`, in `otter-mail-desktop` and `otter-mail-web`) with its
   commits and a deploy to `stable` or `nightly`. A commit or PR that says
   `Fixes <SHORT-ID>` (the issue's ID, e.g. `OTTER-MAIL-DESKTOP-1A`, not the number in its URL)
   links to the issue, and the issue resolves when a release holding that commit is made; an
   event from a later version reopens it as a regression.

   Keep unrelated short IDs out of a commit or PR containing a `Fixes` line. Sentry can
   associate later IDs with that fix too. Use issue URLs to discuss reports that need
   more evidence. Check each issue's activity after release to confirm what changed.

   Relay events use `otter-mail-relay@<Cloudflare version ID>`. The Release
   workflow uploads symbols without attaching commits to that release. For a Relay fix,
   verify the affected Worker's deployment and the original failure path before resolving
   the issue manually in Sentry.

   Sentry resolves an issue only through a release in the issue's own project, so the iPhone has
   its own: the last step of the Release workflow's iPhone job (`scripts/sentry-release-ios.ts`)
   runs once App Store Connect has the build, and creates `otter-mail-ios@<version>+<build>` in
   `otter-mail-ios`, the exact name the app reports (`packages/mobile/src/error-reports.ts`;
   Otter Agents' `otter-agents-ios@…` in its own project, with `--app agents`). It attaches every
   commit from the previous `ios-vX.Y.Z` tag to the released commit, then finalizes the release.
   An iPhone fix says `Fixes OTTER-MAIL-IOS-<n>` and resolves with the next iPhone release. If
   the step fails, the build and tag still go out: make the release by hand, as below.

   iPhone releases before this step (up to `ios-v0.8.5`) have no commits in Sentry, so fixes they
   shipped (OTTER-MAIL-IOS-2, in 0.8.5) stay open. To reconcile one, by hand and on purpose:
   `node scripts/sentry-release-ios.ts --version 0.8.5 --build 202611042249 --ref ios-v0.8.5`
   with `SENTRY_AUTH_TOKEN` and `SENTRY_ORG` set. The build is in that run's log ("Uploaded
   0.8.5 (…)") and in TestFlight; a name that differs from what devices report makes a release
   no event belongs to. Or resolve the issue in Sentry's UI.
