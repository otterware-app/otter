# Connections

Status: agreed direction (reviewed by Codex and Muse Wonder, 2026-11-02); built in steps.

## Why

The original `MailAccount` combined a sign-in to an outside service (Google, Microsoft,
an IMAP server) with the mailbox it provided. That made several things hard to express.

- A calendar used to require a mailbox with mail access.
- Todoist still keeps its token per device, outside the Otter account.
- Core lacked a record of granted services. New permissions such as #188's
  `calendar.readonly` and the earlier `gmail.settings.basic` surfaced as a vague "sign in again"
  per feature, often with nowhere to do it.
- Agents needed a single picture of the user's connections.

## Words

- **Otter account**. Otter Accounts owns the identity. The relay uses it to scope linked
  mailboxes and synchronized data.
- A **connection** is one sign-in to an outside service such as Google, Microsoft, an IMAP
  server (including iCloud) or Todoist. Drive and Accounting use the Otter account directly.
- A **resource** is what a built-in connection provides. `ResourceKind` currently covers
  `mail` (a mailbox) and `calendar` (the service's calendars). A connection only offers
  services its provider supports. IMAP, for example, offers mail alone.
- **Address**: one of a mailbox's From addresses (its own, `sendAs`).
- **Mail features** such as Translation and Sign-in codes appear in Settings → Mail. Agents
  have their own category.

## Decisions

- **Derived, never migrated.** Built-in connections are computed from `accounts.json` and the
  live sign-ins. No stored or synced shape changes: not `accounts.json`, not the relay's
  `linked_accounts`, not preferences. What needs permission is computed, never persisted.
- **Ids.** A built-in connection's id is its mailbox's id, the bare address, as every stored key
  is (accounts, the relay's `(userId, email)` key, preferences by address). The same address on
  Google and on IMAP at once stays unsupported. Namespaced ids (`todoist:<user id>`) are for
  extension connections, later.
- **Permission state is per operation, and honest about what's unknown.** Calendar "list every
  calendar" (`calendar.calendarlist.readonly`, or the older `calendar.readonly`) and "answer
  invitations" (`calendar.events`, or the older `calendar.events.owned`) are separate. Without recorded grants, a need is inferred from the provider
  refusing that operation, held in memory, and cleared when the connection signs in again.
  `NoCalendarAccess` also covers disabled APIs, so the copy says what's missing ("Only your main
  calendar is showing"), not why.
- **A sign-in asks only for the services chosen.** Adding a Google or Microsoft account first
  asks what it's for (Mail, Calendar), and the sign-in asks for those services' scopes only
  (contracts' `gmailScopes`, `outlookScopes`). The account records what it was granted
  (`services`, absent: every one); an account without mail is never synced or asked for mail,
  one without a calendar has none.
- **Allow = sign in again for that address**, asking for what it has plus what's being allowed
  (`servicesToAsk`), so allowing one service never drops another. It keeps the mailbox's
  settings (fixed in #193) and says so when another account was chosen at Google. Microsoft's
  refreshes ask for the scopes the sign-in was granted (kept with the desktop's tokens and in
  the relay's sealed token), never more.
- **Copy names the consequence, not the scope**: "Only your main calendar is showing · Allow
  calendar access", never `calendar.calendarlist.readonly`.
- **Settings → Accounts** combines two sources. Core supplies the built-in connection summaries.
  The renderer reads extension connections such as Todoist from the UI registry. The extension's
  manifest identifies its category and its UI contribution provides the status.
- **Todoist stays device-local** until connections have ownership (which Otter account), "remove
  here" vs "remove everywhere", and per-key merging in preferences (sections are written whole;
  the iPhone writes back what it pulled). Its secrets carry no user id today.

## Steps

0. **#193**: an Allow button on the calendar's notice; re-sign-in keeps mailbox settings.
1. **Connections view** (done):
   - `packages/contracts/src/connections.ts` defines `ConnectionSummary`, `ConnectionResource`,
     `AccessNeed` and `ResourceKind`.
   - `packages/core/src/identity/connections.ts` derives `listConnections()` from accounts and
     provider capabilities. A calendar probe records `NoCalendarAccess` until the operation
     succeeds or the account signs in again. Gmail signature saving uses `signatureInGmail === false`.
     `identity/connection-operations.ts` exposes `connections:list`. The client refreshes on
     `connections:changed`.
   - renderer: one `useAllowAccess` flow; the calendar notice and Settings use it. Each
     mailbox's Settings page shows what its connection provides and what needs permission, with
     the Allow button; the mailbox list marks "Needs permission";
   - agent: `list_mailboxes` reports what needs permission, so the agent can say "allow calendar
     access" rather than fail.
2. **Grants**. `grantedServices` in `packages/contracts/src/connections.ts` maps Google and
   Microsoft scopes to services. `setGrantedServices` in `packages/core/src/mail/accounts/account-store.ts`
   records the granted services, falling back to those requested when the provider omits scope
   information. Per-operation permission checks still run where necessary.
3. **Connections hub** (done). In Settings → Accounts, each mailbox says what it provides
   (Mail · Calendar). Add account offers Google, Microsoft, IMAP and extension connections.
   `apps/otter-web/src/main/settings/accounts-pane.tsx` lists Todoist through its renderer
   contribution (`connection: { provides, status }`). `pnpm extensions:sync` generates the UI
   list in `apps/otter-web/src/main/extensions/builtins.ts`.
4. **Services on or off** (done): each account's page in Settings › Accounts turns its Mail (the
   mailbox, `mail:mailboxes`) and Calendar (`calendar:off`, which core's calendar sync, reminders
   and the agent's calendar tools follow) on or off, on every device.
5. **Proposed extension connections in core**. A future `registerConnectionProvider` could
   expose per-instance operations, including a Todoist `tasks` resource and agent tools.
   Sync would require ownership and per-key merging.
6. Other proposals include CalDAV, Notion and per-connection agent permissions.
