# Otter Accounts

The shared identity service for Otter applications, at https://accounts.otterware.app.

Better Auth on a Cloudflare Worker with a dedicated D1 database. People sign in with
Google, Microsoft, or an email and password. Otter Mail and Otter Drive use stable Otter
user IDs; each application owns its data and permissions.

## Development and deployment

It lives in the monorepo as `@otter/otter-accounts-server`, sharing Google ID token checks
(`@otter/shared/google-jwt`), Microsoft's personal tenant and the private RPC between it and
the Mail relay (`@otter/contracts/identity`: `MailIdentity`, `IdentityLifecycle`) with
`apps/otter-server`. From the repository root, `pnpm install`, then
`vp run --filter @otter/otter-accounts-server test` (also `typecheck` and `build`), and the repo's
`pnpm lint` and `pnpm fmt`. Tests run the real Worker and D1 with fake Google and Microsoft
signers and token endpoints, a fake Resend, a fake Mail lifecycle service, and real OIDC
code/PKCE exchanges. Test authentication in the local Worker runtime with fake identities,
never real user accounts; no production data is used.

To see the pages locally, put `BETTER_AUTH_URL=http://localhost:8787` and any
`BETTER_AUTH_SECRET` in an ignored `apps/otter-accounts-server/.dev.vars`, then in `apps/otter-accounts-server` run
`pnpm exec wrangler d1 migrations apply otter-accounts --local` and `pnpm dev`. Add
`MICROSOFT_CLIENT_SECRET` and `RESEND_API_KEY` there to show Microsoft and email sign-in.

`wrangler.jsonc` owns the Worker, custom domain, D1 binding and private Mail service
binding. SQL migrations live in `migrations/`; apply them before deploying.
`pnpm run deploy` (in `apps/otter-accounts-server`) applies them and deploys. A release
does it for production ([the servers](../../docs/runbook.md#the-servers)): Cloudflare Workers Builds runs
typechecking and the integration tests, then applies migrations and deploys.
Production requires `BETTER_AUTH_SECRET`, `GOOGLE_AUTH_CLIENT_SECRET` (the current
Otterware Web client), and the original `GOOGLE_WEB_CLIENT_SECRET` for compatibility.
`MICROSOFT_CLIENT_SECRET` and `RESEND_API_KEY` turn on Microsoft and email sign-in
(see below).
Retain the original Mail auth secret: existing session signatures and encrypted signing
keys depend on it. Preserve canonical user IDs, existing session tokens, signing keys and
secrets. Never commit secrets, credentials or database exports. Application data and
permissions belong in the applications, not here.

## Applications and compatibility

- Issuer: `https://accounts.otterware.app/v1/auth`.
- Discovery: `/v1/auth/.well-known/openid-configuration`.
- Sign-in and account settings: `/otter/sign-in`, `/otter/account`.
- Drive client: `otter-drive`; callback `https://drive.otterware.app/api/auth/callback/otter`.
- Mail browser client: `otter-mail`; callback `https://relay.mail.otterware.app/v1/auth/callback/otter`.
- Both are fixed public clients with S256 PKCE, exact redirects, and `openid profile email`.
- Dynamic client registration is disabled.

Accounts cookies use the `__Host-otter-accounts` prefix. Never broaden their domain to
`.otterware.app`: Drive serves executable uploaded content on a sibling origin. Keep Mail's
installed clients working through its private service-binding adapter: Mail retains its old
cookie names/domain through the private `MailIdentity` Worker entrypoint. Native Mail ID-token
sign-in and bearer sessions continue to work. Mail's browser callback exchanges a code,
verifies issuer, audience, nonce and session, then sets the original Mail cookie for that
Accounts session.

Google's existing registered callback stays on the Mail relay. New OAuth flows carry a stored
marker so the callback redirects to Accounts, where the original state cookie is verified.
Gmail permissions, mailbox tokens and preferences remain entirely in Mail.

When upgrading Better Auth from 1.7.6 to 1.7.31 or rolling back, existing sessions stay
signed in. A browser sign-in that starts on one version and returns to the other can fail
with `state_mismatch` on Accounts or Drive. Restart sign-in from the app. The newer version
stores pending OAuth state under a separate identifier prefix. Keep that separation when
handling callbacks.

Mail and Drive use `/otter/session` to automatically reuse a browser login. It exposes only
a boolean, permits credentialed CORS only from the two application origins, and is never cached.
Browser **Sign out of Otter** uses exact-origin POST navigation through Accounts, the Mail
relay and Drive. Each service revokes the session presented by its own cookie and clears it,
including independent sessions preserved during migration. Other browsers, native devices,
CLI sessions and API keys stay signed in. A failed hop stops the flow; it must not silently
claim success. The flow does not rely on best-effort back-channel notification delivery.

The pinned OAuth provider has a small pnpm patch
(`patches/@better-auth__oauth-provider@1.7.6.patch` at the repository root): back-channel
requests use `redirect: "manual"` because Workers rejects `"error"`. Its existing status check
rejects redirects; logout tokens are never forwarded to a redirected URL. A Worker integration
assertion verifies the signed notification actually reaches Drive. Remove the patch when
upstream supports Workers. Browser form pages use `strict-origin` to retain the Origin CSRF
check, and CSP permits only the next service and the fixed final application destination.

Mail's private `IdentityLifecycle` entrypoint disconnects revoked sessions and removes Mail
application data on account deletion. Drive receives signed logout/deletion events. Deletion
fails closed until owned Drive documents/shared drives have been released. Drive's own
sessions and CLI keys remain in Drive; sharing permissions never live in Accounts.

## Sign-in methods

One verified address is one Otter account (one user ID), however it signs in. Better Auth
links a provider to the account with the same address only when both the account and the
provider verified it, so an unverified address never joins or takes over an account.

- **Google.** Google verifies its addresses. The callback stays on the Mail relay (above).
- **Microsoft** (work, school and personal accounts), when `MICROSOFT_CLIENT_ID` (variable;
  the "Otterware" app registration, `b0c4e8bf-e651-456e-9bc6-408a741b36f9`) and
  `MICROSOFT_CLIENT_SECRET` (secret) are both set. Scopes are `openid email profile`; no
  Graph access or refresh token. In the app registration's **Authentication**, add the
  **Web** redirect URI `https://accounts.otterware.app/v1/auth/callback/microsoft`
  (and `http://localhost:8787/v1/auth/callback/microsoft` to try it locally).
  Microsoft's `email` claim is not verified for work and school tenants ("nOAuth"), so it
  counts only for personal accounts (tenant `9188040d-6c67-4c5b-b112-36a304b66dad`), when
  `xms_edov` is true, or when it equals the UPN (`preferred_username`, always in one of the
  tenant's verified domains). Otherwise the sign-in is refused: it neither creates an account
  nor joins one. Adding the `xms_edov` optional claim to the ID token (Token configuration)
  lets more work accounts whose address differs from their UPN sign in.
- **Email and password**, when `RESEND_API_KEY` (secret) is set; `EMAIL_FROM` (variable)
  is the sender, as in Drive. Without it the form is not shown. Sign-up emails a
  confirmation link; the password works only once the address is confirmed, and the link
  signs the user in. "Forgot password?" emails a link to `/otter/reset-password`, which also
  adds a password to a Google or Microsoft account. Signing up with an address that already
  has an account answers the same as any sign-up and emails that link instead. A verified
  Google or Microsoft sign-in removes an unconfirmed sign-up for its address, whose password
  anyone could have chosen. Passwords are 10 to 128 characters.
- Sign-in, sign-up, reset and confirmation requests are rate-limited per client IP
  (`CF-Connecting-IP`) and path in D1 (`rate_limit`). Other endpoints are not limited:
  Mail reaches them from shared servers.

Mail's `MailIdentity.getSession` adds `user.signInMethods`, how the account can sign in, in
the order the methods were added: an array of `"google"`, `"microsoft"` and `"password"`
(the `credential` provider). Mail uses it to offer the matching mailbox after sign-in. The
rest of the session is unchanged.

## Initial migration

1. Back up both existing D1 databases privately and record Time Travel bookmarks.
2. Deploy Mail's additive profile tombstone/lifecycle support. Transfer the existing secrets
   privately; never rotate them as part of the move.
3. Create the Accounts D1 schema and deploy with `MAINTENANCE=true`. Check domain/TLS health.
4. Pause Mail account requests with `IDENTITY_MODE=paused`, export a final snapshot, then run
   `node scripts/prepare-import.ts PRIVATE_MAIL.sql PRIVATE_IDENTITY.sql`. This extracts only
   identity tables. Import into a fresh Accounts database; compare every table count and IDs,
   check foreign keys, and retain all session tokens and signing keys.
5. Enable Accounts, enable Mail's Accounts binding, and update Drive's issuer. Verify old
   Mail bearer/cookie sessions, Mail/Drive login redirects, profiles and application counts.
6. Remove stale authentication rows from Mail while keeping its application profiles. After
   Accounts accepts writes, fix forward: switching to the old identity database would lose
   subsequent sign-ins, session revocations and account changes.

## Google Cloud project and Calendar integration

The shared Google project is [Otterware](https://console.cloud.google.com/home/dashboard?project=otterware),
ID `otterware`, number `997327858649`.
Google's Calendar API is enabled. Mail/Drive keep this service's existing issuer, database,
canonical user IDs, sessions and signing keys. New Google sign-ins use
`997327858649-hvcu3vfk5m83q9jid8g17pv6etmc491v.apps.googleusercontent.com`;
the original Mail Web and native audiences remain trusted for existing apps.

Calendar's Google Desktop client is
`997327858649-lp9asje3r9shdf2iia4ce0vgbm0613n5.apps.googleusercontent.com`.
Its ID and secret are stored as `T3CODE_GOOGLE_CLIENT_ID` (variable) and
`T3CODE_GOOGLE_CLIENT_SECRET` (secret) in `otterware-app/otter-calendar` GitHub settings.
`GOOGLE_CALENDAR_CLIENT_ID` trusts its ID tokens for native Otter sign-in. The Calendar API
grant stays in Calendar; shared identity receives only the Google ID token.
Google branding is verified; sensitive/restricted data-access review still requires updated
demo evidence and Google approval. Mail's existing video is https://youtu.be/BDEHA3mwF9Y,
but it shows the previous project IDs and does not cover Calendar's new client/scopes.

For a browser/CLI OIDC integration, use discovery at
`https://accounts.otterware.app/v1/auth/.well-known/openid-configuration`,
S256 PKCE and `openid profile email`. Use the Otter `sub` as the canonical account ID.
Dynamic client registration is disabled: add a fixed `otter-calendar` client in a SQL migration
once Calendar's exact callback/logout URLs and lifecycle endpoints are implemented.
Mail and Drive's existing registration, origins, cookies and lifecycle hooks stay unchanged.
