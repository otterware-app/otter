# Outlook mailboxes

Outlook (Microsoft 365 work and school mailboxes, and personal outlook.com, hotmail.com and
live.com ones) is a provider of its own, through Microsoft Graph, next to Gmail's API and IMAP
(docs/imap.md has the layers). Everything above the provider sees mail as messages carrying
labels, so lists, the reader, search, undo and custom mailboxes work as they do for Gmail.

```
MailProvider               extensions/mail/core/providers/provider.ts
  ├─ gmail/
  ├─ imap/
  └─ outlook/              Microsoft Graph: folders + categories as labels, delta sync,
                           Outlook's search, a Graph subscription → relay push
```

Paths starting with `outlook/` below are relative to `extensions/mail/core/providers/`.

## Shared mailboxes

Open the Microsoft 365 account in Settings → Accounts on desktop or web, or directly in
Settings on iPhone. Choose **Add shared mailbox**. Enter an address or choose **Find mailboxes**.
Shared mail asks for
`Mail.ReadWrite.Shared` and `Mail.Send.Shared`. Discovery also asks for `User.ReadBasic.All`.
It checks Inbox access for up to 20 directory entries at a time. This can include delegated
personal mailboxes. Hidden entries and aliases may require entering the sign-in address.
Exchange checks Send As and Send on Behalf separately when a message is sent.

The mailbox uses the original sign-in for Graph requests to `/users/{id}`. Its mail, drafts
and settings are separate on this device. It syncs by polling, without a Graph subscription
or calendar. On iPhone it has no separate push registration. Removing a shared mailbox
keeps the original sign-in. Removing the connection removes its local shared mailboxes too.

## Signing in

- Microsoft OAuth uses `login.microsoftonline.com/common` for both account types.
  `outlookScopes` in `packages/contracts/src/microsoft.ts` requests `Mail.ReadWrite`,
  `Mail.Send` and `MailboxSettings.ReadWrite` for Mail and `Calendars.ReadWrite` for Calendar.
  All sign-ins request `User.Read` and `offline_access` for a refresh token.
- `packages/runtime/src/platform.ts` defines `MicrosoftAuth` alongside `GoogleAuth`.
  - The desktop app signs in itself, installed-app flow with PKCE and a loopback redirect
    (`http://localhost:<port>`), as a public client (no secret); tokens sealed with safeStorage
    in `microsoft-tokens.json` (`apps/otter-desktop/src/services/microsoft-oauth.ts`).
  - The web app signs in through the relay's popup (`/v1/outlook/authorize`), which exchanges the
    code with its confidential client and seals the refresh token for the Otter user; the browser
    keeps the sealed token and asks `/v1/outlook/token` for access tokens
    (`apps/otter-web/src/web/mail-oauth.ts`). The relay registers these endpoints in
    `apps/otter-server/src/provider-routes.ts` and handles the exchange in
    `apps/otter-server/src/outlook.ts`.
- Microsoft rotates refresh tokens: every refresh stores the new one (the relay answers a new
  sealed token).
- The mailbox's address is Graph's `/me` `mail` (else `userPrincipalName`), lowercased; it's the
  account's id.
- Linking it to the Otter account proves the sign-in with a Microsoft ID token
  (`PUT /v1/accounts/:email` with `provider: "outlook"`). Microsoft's `email` claim isn't verified
  for work accounts, so the relay takes the address from `preferred_username`, or from `email`
  only for personal accounts or with the `xms_edov` claim (`apps/otter-server/src/microsoft-jwt.ts`).
- Builds without a Microsoft client (`OTTER_MICROSOFT_CLIENT_ID` on the desktop, the relay's
  `MICROSOFT_CLIENT_ID` and secret for the web app) don't offer Outlook (`gmail:mailProviders`).
  The Azure app registration is described in apps/otter-server/README.md.

## Outlook on the Gmail-shaped cache

- Ids are Graph's immutable ids (`Prefer: IdType="ImmutableId"` on every request), so a message
  keeps its id when it moves between folders, as a Gmail message does when its labels change.
  Threads are Graph's `conversationId`.
- Folders: Inbox → `INBOX`, Sent Items → `SENT`, Drafts → `DRAFT`, Deleted Items → `TRASH`,
  Junk Email → `SPAM` (folders inside the last two count as them), Archive → `ARCHIVE` (shown
  as Archive in the sidebar with Outlook's counts, in place of Gmail's All Mail and Important:
  `capabilities.archiveFolder`), Scheduled → `SNOOZED` (where Outlook's Snooze keeps mail till
  it's due; Snoozed in the sidebar). Other folders are user labels `folder:<id>`, named by their
  path. Outbox, Conversation History and Sync Issues aren't synced. Each folder's delta state keeps the label its cached mail carries, so a folder whose
  label changes (moved into Deleted Items; the Archive, unlabelled before) relabels its mail.
- Drafts shows one row per unsent message, sorted by Graph’s last modification time.
  Replies in the same conversation stay separate. Discard moves just the chosen draft
  to Deleted Items.
- Categories are labels `category:<name>`: several per message, with Outlook's preset colors
  (picking a color in the app takes the nearest preset). New labels are categories. Outlook
  can't rename a category, so renaming makes a new one and moves it onto its messages.
- Flagged → `STARRED` (Flagged in the sidebar), unread → `UNREAD`, high importance → `IMPORTANT`.
- Writes (`outlook/writes.ts`): those three are message properties, categories are set on the
  message; adding a folder label (ARCHIVE included) moves the message there; removing its
  folder's label moves it to Archive (`POST /me/messages/{id}/move`, `destinationId: "archive"`),
  as Outlook's Archive button does (out of Junk, Deleted Items or the Archive: back to Inbox, or
  Sent Items for your own mail). Junk and Not junk on someone else's mail use beta's
  `markAsJunk` / `markAsNotJunk`, as Outlook's Junk button does: the sender joins (or leaves)
  Blocked senders, so their next mail goes to Junk too; if Graph refuses, a plain move. A
  conversation moved from a folder's list (archive, delete, junk, move, back to the Inbox) moves
  only what's in that folder, as Outlook's own conversation actions do: your replies stay in Sent
  Items, mail in Deleted Items stays there (contracts' `inThreadChange`; the lists and the reader
  pass the folder as `from`). From elsewhere (Flagged, a category, search, an agent) it takes
  the conversation as listed, without Deleted Items and Junk, and sent mail and drafts stay put
  unless it's deleted. The cache shows the move at once (contracts' `landLabelChange`). Lists
  outside Deleted Items and Junk roll a conversation up from the rest of it, so a discarded
  draft doesn't make an Inbox conversation look deleted. Discarding a draft moves it to Deleted
  Items, as Outlook's Discard does. The app's Archive
  (button, `e`, bulk) archives from any of your folders, as Outlook's does: in a folder's list it
  takes that folder away (`extensions/mail/client/archive.ts`). Deleting a folder label
  deletes the folder (it goes to Deleted Items with its mail, as in Outlook); deleting a category
  takes it off every message. Delete forever and Empty Trash / Junk are Graph's plain `DELETE`, as
  Outlook deletes from Deleted Items: the mail leaves every folder but stays in Outlook's Recover
  deleted items (never `permanentDelete`, which purges it).
- Scheduled sends (`outlook/send.ts`): the draft gets PidTagDeferredSendTime (MAPI `0x3FEF`;
  Graph has no field for it), moves to the Outbox and is sent. Exchange holds it there, locked
  against edits and moves, and sends it at that time to Sent Items, keeping its id. The Outbox
  isn't synced, so it never shows as a draft nobody can edit. Cancelling deletes it (only that
  works); the app restores a draft from its own copy.
- Graph allows 4 requests in flight per mailbox: requests take turns, the user's first, then
  sync, backfill and offline downloads (`packages/runtime/src/connections/graph.ts`). Reads of many messages go in
  `$batch`es of 20; a 429 makes background work stand down for Graph's Retry-After.

## Sync

- A delta query per folder (`outlook/sync.ts`). A folder's first delta lists everything in it,
  page by page, in the backfill lane, the inbox first; the next page's link is kept, so it
  resumes. Its last page gives a delta link, and every sync run then asks each listed folder
  what changed: new mail, read/flag/category changes, and messages that left it, which are
  looked up (immutable ids) to see where they went, or dropped when they're gone.
- A brand-new mailbox shows the newest 50 messages of its inbox right away; lists page past the
  cache from the server (`listIds`) until every folder is listed.
- The folder tree (names and Outlook's counts) and the categories are re-read when mail changed
  (at most every 30 seconds) and every 2 minutes. A folder deleted for good drops its cached mail;
  one whose label changed (moved into Deleted Items) is listed again.
- Read/flag updates in a delta can omit unchanged headers. Sync resolves changed message IDs to
  full summaries through `$batch` before updating the cache, keeping subjects, dates, conversations
  and unrelated labels intact.
- An expired delta (410) lists that folder again.

## Reading, sending, search

- Bodies, inline images, attachments and headers come from the message's MIME source
  (`/messages/{id}/$value`, parsed with postal-mime as IMAP's are). Attachment ids are indexes
  into that list.
- Draft edits use Graph's `changeKey` separately from the immutable message ID, with revision checks
  and the returned ETag for conditional writes. Cached bodies keep their revision and Bcc.
  The attachment cache is keyed by draft revision. Each file write advances the key, so
  [draft verification](../extensions/mail/core/providers/outlook/draft-files.ts) compares
  the message before and after the upload and checks the attachment IDs, including the ID in
  [the final chunk's receipt](https://learn.microsoft.com/en-us/graph/outlook-large-attachments).
  When an ID is unavailable or in a different format, Otter compares the saved file's SHA-256
  digest with the local bytes before accepting the new revision.
- Send checks the saved revision and stages a fresh outgoing draft, including for scheduled
  sends. A reply uses `createReply` on the message it answers (its `In-Reply-To`, else the
  thread's latest) to keep the conversation together. The outgoing copy gets the composer's
  recipients, subject, HTML and attachments (an upload session for those over 3 MB) before
  `/send`. A concurrent edit to the saved draft therefore cannot change the recipients or
  files being sent. After Outlook accepts the submission, Otter deletes the saved draft only
  if its revision still matches. Ready-made MIME (unsubscribe mail, invitation replies) goes
  through `/sendMail` as MIME.
- Search is Outlook's (`$search`, KQL), with Gmail's common operators translated: `from:`, `to:`,
  `cc:` (`me` is the mailbox's address), `subject:`, `has:attachment`, `after:`/`before:`, `newer_than:`/`older_than:`, and `in:` a
  folder; `is:unread`, `is:starred`, `is:important` and categories are checked on each result.
- Signatures stay on the device and sync as a preference, as IMAP's do: Graph doesn't expose
  Outlook's.

## Live mail

A Graph subscription on the mailbox's messages (`outlook/watch.ts`) sends every change to the
relay. `POST /v1/outlook/watch` supplies the callback (`/push/outlook/:email` in
`apps/otter-server/src/push-routes.ts`) and `clientState`
(an HMAC of the address, checked on every notification). The relay answers Graph's validation
handshake and publishes a `mail` event to every Otter user who linked the mailbox as Outlook;
devices sync on it as on a Gmail push. Each signed-in device keeps its own subscription,
renewed a day before it lapses (they last under three days); without one, the device polls.

## Calendar

The mailbox's default Outlook calendar (`extensions/calendar/core/providers/microsoft.ts`): invitations are answered in place
(`accept`/`decline`/`tentativelyAccept`, the organizer told), found by the invitation's UID
(`iCalUId`); the agents' calendar tools list, read, create, change and delete events. A video
call is a Teams meeting where the account can have one.

## The iPhone app

Otter Mail for iPhone uses the same Outlook provider as the desktop and web apps.

- Sign-in uses PKCE in a browser sheet, returning to `msauth.<bundle id>://auth`.
  Refresh tokens and requested scopes stay in the iPhone's Keychain. Both the app and its
  notification extension use those scopes when refreshing the original sign-in.
- The app lists cached conversation summaries as it syncs, follows Graph deltas, and
  fetches bodies and attachments as needed.

- Optional verified APNs use a separate server `Mail.ReadBasic` grant; the phone fetches the
  preview directly through Graph. The server renews that subscription without relying on app
  launches. See [background notifications](../apps/otter-mail-mobile/README.md#verified-background-notifications).
- It lacks: Outlook's calendar (invitations), and making,
  renaming or deleting labels (the iPhone doesn't for any mailbox).

## Not yet

- Focused Inbox, Outlook's server signatures and rules, and sender photos.
