# Features

Every user-facing feature and where it works, checked against the code. Mac and Web are the
same renderer (`apps/otter-web`) over core, so they match unless noted; the iPhone app is its own
Expo app (`apps/otter-mail-mobile`) over the same core. Otter Agents, the second iPhone app, has [its own section](#otter-agents-iphone). Gmail, IMAP and Outlook are noted where they differ
([Outlook](outlook.md): Microsoft Graph, on Mac, Linux, web and iPhone).
The Mac app supports Apple Silicon Macs (arm64).
The Linux app is the same desktop app; it matches the Mac column except where
[Linux](#linux) says otherwise.

✓ supported · — not supported · a note means partly, or differently

An app shows only what it supports: what it doesn't have isn't listed, switched off, or pointed
to another app. This page is where they're compared.

## Linux

A .deb for Debian 12+ and Ubuntu 22.04+ (x64 and arm64), installed with apt, updating itself
from GitHub Releases. Everything in the Mac column works the same, except:

| Feature                    | Linux                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| Window                     | frameless; minimize, maximize and close over the top bar's right end                      |
| Window glass               | — (a solid frame)                                                                         |
| Shortcuts                  | Ctrl where the Mac uses ⌘, in shortcuts and clicks (shown so everywhere)                  |
| Closing the window         | quits (no Dock to bring it back); launching it again opens it                             |
| Open at login              | ✓ (an XDG autostart entry)                                                                |
| Default mail app           | ✓ (xdg; the list is the apps that open mailto: links)                                     |
| Dock badge                 | —                                                                                         |
| Translation                | — (no on-device translator)                                                               |
| Tabs out into windows      | — (reorder only: Wayland doesn't let an app move its windows)                             |
| Saved passwords and tokens | require an available desktop keyring (GNOME Keyring or KWallet)                           |
| Updates                    | the .deb; "Restart to update" asks for the admin password (not installed on quit)         |
| Feedback to a local agent  | ✓ (x-terminal-emulator, or a chosen terminal)                                             |
| Back / Forward             | Ctrl+[ Ctrl+] and the mouse's buttons; no trackpad swipes (a tilt wheel scrolls the same) |

## Getting started

| Feature                                                             | Mac                      | Web | iPhone              |
| ------------------------------------------------------------------- | ------------------------ | --- | ------------------- |
| Setup: a mailbox, the look, notifications, the agent, keys practice | ✓ (plus login, mail app) | ✓   | welcome screen only |
| Tour of the app on your own mail (⌘K, Settings → General)           | ✓                        | ✓   | —                   |

## Mailboxes & accounts

Settings › Accounts holds your Otter account, which gives Sync (mailboxes, agents, chats and
preferences on every device) and Drive (turned on or off there; its settings in Settings › Drive),
and every account you've signed in to (Google, Microsoft, iCloud, IMAP), with the services
connected here (Todoist). Each account
opens to its sign-in, its services (Mail and Calendar, each turned on or off on every device), its
mailbox's name, color, picture, signature and Send from, iPhone notifications and removal. Adding
one with more than mail (Google, Microsoft) first asks what it's for, Mail, Calendar or both, as
macOS's Internet Accounts does, and Google or Microsoft is asked to allow only that; turning on a
service it wasn't allowed signs in again to allow it. With every account's Mail off, Mail says so
and links to Accounts. Settings › Mail is what the sidebar shows, in its order (each account's
mailbox, alias mailboxes and custom mailboxes), how mail is checked and read, and Mail's built-in
features (Sign-in codes, Calendar invites, Translation).
On iPhone, both apps' Settings follow one order: your Otter account (its page: devices, sign out,
delete), Accounts (Otter Mail: each account opens to its sign-in, its Mail, on or off on every
device, notifications, name, color, signature and removal; Add account offers Google, Microsoft
or IMAP; accounts used only for Calendar aren't listed), Appearance, Modules (Mail; Agents and
Drive), each a page with its settings, then Privacy and About.

| Feature                                                                                                                                                                                                                                                                                                                               | Mac                | Web                                 | iPhone                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ----------------------------------- | ----------------------------------------- |
| Add a Gmail mailbox (Google sign-in)                                                                                                                                                                                                                                                                                                  | ✓ (loopback OAuth) | ✓ (popup; tokens kept by the relay) | ✓ (PKCE)                                  |
| Add an IMAP mailbox, servers discovered                                                                                                                                                                                                                                                                                               | ✓                  | ✓ (no domain autoconfig file: CORS) | ✓                                         |
| Add an Outlook mailbox (Microsoft sign-in)                                                                                                                                                                                                                                                                                            | ✓ (loopback OAuth) | ✓ (popup; tokens kept by the relay) | ✓ (PKCE)                                  |
| Microsoft 365 shared mailboxes, by address or directory lookup                                                                                                                                                                                                                                                                        | ✓                  | ✓                                   | ✓                                         |
| IMAP shared folders advertised through NAMESPACE                                                                                                                                                                                                                                                                                      | ✓                  | ✓                                   | ✓                                         |
| Provider icons in mailbox settings (Gmail, Outlook, iCloud, IMAP)                                                                                                                                                                                                                                                                     | ✓                  | ✓                                   | ✓ (iCloud's: IMAP's)                      |
| IMAP through the relay tunnel                                                                                                                                                                                                                                                                                                         | — (direct)         | ✓ (TLS 1.3 servers only)            | — (direct)                                |
| Several mailboxes: on/off, reorder (drag them in the sidebar, all together; alias mailboxes anywhere)                                                                                                                                                                                                                                 | ✓                  | ✓                                   | ✓ (aliases by parent)                     |
| One sidebar: a mailbox at a time with a switcher, or all together with their folders, each closing to its row (Settings › Appearance)                                                                                                                                                                                                 | ✓                  | ✓                                   | — (bar menu)                              |
| Modules in the rail down the window's left edge, beside the sidebar and shown when it's hidden: Mail, Calendar, Drive, Browser (desktop), Agents (G M, G C, G D, G B, G A); each its own sidebar, back where it was; enable/disable in Settings › Modules; drag to reorder (this computer); Settings and a waiting update at its foot | ✓                  | ✓ (no Browser)                      | —                                         |
| Settings → Appearance → Navigation style switches between the default rail and a menu with the active module icon and optional workspace name. Both put Settings and updates at bottom left, even with the sidebar closed. Show module indicators adds notification dots to either layout and defaults to off.                        | ✓                  | ✓                                   | —                                         |
| ⌘-click a place (folder, conversation, chat, mode, Settings), or right-click → Open in New Window: a new window                                                                                                                                                                                                                       | ✓                  | ✓ (browser window)                  | —                                         |
| Sidebar: each mailbox opens to its folders and labels                                                                                                                                                                                                                                                                                 | ✓                  | ✓                                   | — (bar menu)                              |
| Custom mailboxes: several mailboxes as one (every mailbox, or those picked), their folders combined; in the switcher, ⌘1…⌘9 and ⌘K                                                                                                                                                                                                    | ✓                  | ✓                                   | ✓ (made on the Mac or the web)            |
| Customize sidebar: folders' order, Always show / Show when badged / Don't show (the rest under More), for every mailbox or one; count or dot badges                                                                                                                                                                                   | ✓                  | ✓                                   | —                                         |
| Sidebar hidden: hover the window's edge to peek                                                                                                                                                                                                                                                                                       | ✓                  | ✓                                   | —                                         |
| Rename and color a mailbox (synced)                                                                                                                                                                                                                                                                                                   | ✓                  | ✓                                   | ✓                                         |
| Own mailbox for a Send from address (IMAP): a tab, filtered folders, name, color, signature; synced                                                                                                                                                                                                                                   | ✓                  | ✓                                   | ✓ (made on Mac, web)                      |
| A message Bcc'd to two of your addresses: a copy in each alias mailbox, shown once elsewhere                                                                                                                                                                                                                                          | ✓                  | ✓                                   | ✓                                         |
| The parent without its alias mailboxes' mail (a switch; synced)                                                                                                                                                                                                                                                                       | ✓                  | ✓                                   | —                                         |
| Google profile picture per mailbox                                                                                                                                                                                                                                                                                                    | ✓ (kept current)   | ✓ (kept current)                    | ✓                                         |
| Your own picture for a mailbox (Settings › Accounts; synced, over Google's)                                                                                                                                                                                                                                                           | ✓                  | ✓                                   | shown                                     |
| Your own picture for an alias mailbox (its settings; synced with its parent)                                                                                                                                                                                                                                                          | ✓                  | ✓                                   | shown                                     |
| Remove a mailbox (unlinks it everywhere)                                                                                                                                                                                                                                                                                              | ✓                  | ✓                                   | ✓                                         |
| Mailbox linked elsewhere shows "signed out"                                                                                                                                                                                                                                                                                           | ✓                  | ✓                                   | ✓                                         |
| Sync health at the foot of the sidebar, Sync now                                                                                                                                                                                                                                                                                      | ✓                  | ✓                                   | ✓ (in the folders sheet; pull to refresh) |
| Refused sign-in: toast and card to sign in again                                                                                                                                                                                                                                                                                      | ✓                  | ✓                                   | ✓ (banner on the list)                    |
| Missing permission (calendar, Gmail signatures): "Needs permission", Settings › Access, an Allow button                                                                                                                                                                                                                               | ✓                  | ✓                                   | —                                         |
| Demo mailbox                                                                                                                                                                                                                                                                                                                          | —                  | `pnpm dev:fake` only                | TestFlight / Xcode only                   |

## Reading

| Feature                                                                                | Mac                                                                      | Web                                                                 | iPhone                                                              |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Conversations, earlier messages collapsed                                              | ✓                                                                        | ✓                                                                   | ✓                                                                   |
| Message details (sender, recipients, and date)                                         | ✓                                                                        | ✓                                                                   | —                                                                   |
| A link for each mailbox, conversation and Settings page; Back / Forward                | ✓ (⌘[ ⌘], mouse buttons, Logi Options+'s or trackpad swipes)             | ✓ (the browser's; a reload keeps your place)                        | —                                                                   |
| HTML mail, inline (cid) images                                                         | ✓                                                                        | ✓                                                                   | ✓                                                                   |
| Remote images                                                                          | load; broken ones proxied by backend                                     | load; proxy only where CORS lets                                    | load                                                                |
| Remote-image blocking                                                                  | —                                                                        | —                                                                   | —                                                                   |
| Select and copy message text: a word, a sentence, any range                            | ✓                                                                        | ✓                                                                   | ✓                                                                   |
| Phone numbers in a message: click for Call, Send Message, Copy                         | ✓ (Linux: Copy)                                                          | ✓ (Call and Message on a Mac)                                       | plain text: the system's (tap, hold for more); HTML: `tel:` links   |
| Quoted text collapsed                                                                  | ✓ (HTML and plain text)                                                  | ✓                                                                   | plain text only                                                     |
| Attachments                                                                            | preview in app (⌘F finds), save, open in default app, drag out to Finder | preview in app (⌘F finds), save                                     | Quick Look, save / share                                            |
| Unsubscribe (one-click, web, mailto)                                                   | ✓                                                                        | ✓                                                                   | ✓                                                                   |
| Conversation summary (people, files, list)                                             | ✓                                                                        | ✓                                                                   | —                                                                   |
| Sender hover card (write, search, ask)                                                 | ✓                                                                        | ✓                                                                   | —                                                                   |
| Sign-in code card (the code a verification email carries; Copy & trash)                | ✓                                                                        | ✓                                                                   | ✓; in the reader, and on list rows for half an hour                 |
| Gmail category chips                                                                   | Gmail                                                                    | Gmail                                                               | —                                                                   |
| Folders: Inbox, Starred or Flagged, Sent, Drafts, Important, All, Archive, Junk, Trash | ✓ (Gmail: Starred, Important, All; Outlook, IMAP: Flagged, Archive)      | ✓ (Gmail: Starred, Important, All; Outlook, IMAP: Flagged, Archive) | ✓ (Gmail: Starred, Important, All; Outlook, IMAP: Flagged, Archive) |
| Print, show original                                                                   | —                                                                        | —                                                                   | —                                                                   |

## Organizing

| Feature                                  | Mac                                                                | Web                             | iPhone                                                   |
| ---------------------------------------- | ------------------------------------------------------------------ | ------------------------------- | -------------------------------------------------------- |
| Archive, trash, restore, junk / not junk | ✓                                                                  | ✓                               | ✓                                                        |
| Delete forever                           | ✓                                                                  | ✓                               | ✓                                                        |
| Empty Trash / Empty Junk                 | ✓                                                                  | ✓                               | —                                                        |
| Star (flag), read / unread               | ✓                                                                  | ✓                               | ✓                                                        |
| Mark all as read                         | ✓ (a folder's menu)                                                | ✓ (a folder's menu)             | ✓                                                        |
| Multi-select and bulk actions            | ✓ (⌥/⇧-click, ⇧↑/⇧↓, Select all)                                   | ✓                               | ✓ (archive, trash, read / unread, junk, move, labels)    |
| Undo and redo (z ⌘Z, ⇧Z ⇧⌘Z)             | ✓                                                                  | ✓                               | Undo archive/trash (6 seconds)                           |
| Apply / remove labels                    | ✓ (IMAP: move to folder; Outlook: categories, or move to a folder) | ✓                               | ✓ (IMAP: move; Outlook: categories, or move to a folder) |
| Create, rename, delete labels            | ✓ (IMAP: folders; Outlook: categories; folders rename, delete)     | ✓                               | —                                                        |
| Label colors                             | edit (Gmail; Outlook: its preset colors)                           | edit (Gmail, Outlook)           | shown (Gmail, Outlook)                                   |
| Nested labels                            | ✓                                                                  | ✓                               | —                                                        |
| Drag conversations onto labels           | ✓                                                                  | ✓                               | —                                                        |
| Swipe actions                            | —                                                                  | —                               | ✓ (archive right, trash left)                            |
| After archive: next / previous           | ✓                                                                  | ✓                               | ✓                                                        |
| Snooze                                   | ✓ (on this device, while open)                                     | ✓ (on this browser, while open) | —                                                        |

Outlook messages live in one folder and can have several colored categories. Its sidebar lists
Folders and Categories in separate sections on every app. On Mac and web, Move to lists folders;
Categorize lists categories. Applying a category keeps the message in
its folder. Deleting an Outlook folder moves it and its mail to Deleted Items.

## Modules, connections & Labs

**Settings → Modules** controls workspaces in the rail. Hiding a workspace leaves its
connections, background sync and tools available. **Settings → Mail** has sign-in codes,
Calendar invitations and Translation. Drive and Accounting have their own settings.
**Settings → Accounts** manages service connections. **Settings → Agents** manages agents
and chats. **Settings → Labs** holds experiments available on the current release channel.

**Settings → Extensions** separates Discover, Installed, Updates and Built in. Search by
name, publisher or action and filter by what the extension adds. On desktop and web, sign in
to install reviewed extensions such as Issue Lists. The two iPhone apps use integrations
chosen by Otter maintainers for each app.
Review its data use, choose permissions and add a local project. Installations and grants
belong to this device and account. Turning off an extension keeps its local data.
Removing it deletes the data. See [extensions and permissions](extensions.md).

| Feature                                                                                                                                                                                             | Mac | Web                         | iPhone                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | --------------------------- | ----------------------------------------- |
| Settings → Extensions with install, permissions, updates, rollback and removal                                                                                                                      | ✓   | ✓                           | —                                         |
| Settings → Modules with rail visibility and opt-in modules                                                                                                                                          | ✓   | ✓                           | —                                         |
| Settings › Labs: beta and alpha experimental toggles and selects                                                                                                                                    | ✓   | ✓                           | —                                         |
| Mail features (Sign-in codes, Calendar invites, Translation) directly under Settings › Mail                                                                                                         | ✓   | ✓                           | —                                         |
| Agents: none at first; + adds one of any kind, as many of each as you like (several Hermes servers, OpenClaw gateways, Claude or Codex setups), each with its own name, picture, connection and key | ✓   | ✓ (Hermes, OpenClaw, varys) | — (Otter Agents: Hermes, OpenClaw, varys) |

## Todoist

Implementation boundaries and removal steps: [Todoist feature guide](integrations/todoist.md).

Connect with Todoist in Settings → Accounts (browser consent with PKCE), or use a personal
API token. Credentials stay on each device; OAuth tokens refresh automatically. Todoist data
is fetched on demand and needs an internet connection. In `pnpm dev:fake`, Connect with Todoist
opens a pretend account, or use token `demo`; no requests are sent to Todoist. Demo filters
support search, today, overdue, 7 days, priorities and labels with `&` / `|`.

| Feature                                                           | Mac          | Web | iPhone |
| ----------------------------------------------------------------- | ------------ | --- | ------ |
| Browser sign-in, API token, reconnect, disconnect                 | ✓            | ✓   | —      |
| Create tasks from email (reader toolbar and reader/list menus)    | ✓            | ✓   | —      |
| Title, notes, project, natural-language due date, priority        | ✓            | ✓   | —      |
| Labels, project sections, shared-project assignees                | ✓            | ✓   | —      |
| Edit tasks, move projects/sections, reschedule or clear due dates | ✓            | ✓   | —      |
| Add/remove timed reminders from the task editor                   | ✓            | ✓   | —      |
| Clickable link back to the email in Otter                         | ✓ (web link) | ✓   | —      |
| Browse active tasks by project, load more, refresh                | ✓            | ✓   | —      |
| Today & overdue, Upcoming (7 days), search and Todoist filters    | ✓            | ✓   | —      |
| Complete tasks (recurring tasks advance to their next occurrence) | ✓            | ✓   | —      |
| Open task in Todoist, create a task without an email              | ✓            | ✓   | —      |
| Command palette: Browse Todoist tasks                             | ✓            | ✓   | —      |

Reminders are delivered by Todoist using the user's notification settings and account
entitlements. Create the task first, then add a reminder in Edit. OAuth uses Todoist's public
client registration, so no client secret is bundled. The web callback is shipped with the site;
the Mac app receives its callback on a temporary localhost listener.

## Otter Drive

Implementation boundaries and removal steps: [Otter Drive feature guide](integrations/otter-drive.md).

Drive is a workspace beside Mail, Calendar and Agent (its mark in the rail, ⌘K's "Open
Drive", `/drive/<folder>/<document>`), laid out like Otter Drive: the sidebar picks a drive (My
Drive, your shared drives, Shared with me) with Mail's mailbox picker, filters it (Type, Updated
this week, Archived), searches it, and lists its folders and documents; the main area shows the
open document, or the drive's documents as a grid of thumbnails, with the folder's path above and
its sort (last updated, name). Every kind Otter Drive shows:
Markdown, text, CSV/TSV and Excel workbooks (with their sheets) drawn in the app's style; videos,
images, pages, sites of several files, PDFs and the rest from Drive's content host. A document renames in place,
switches versions, copies its link or a prompt for an agent, downloads (its file, or a site as a
zip), takes a new version, moves to another of your folders, archives and restores, and once
archived deletes for good, from its More menu or a right-click. Folders are made, renamed, moved
and (empty) deleted the same way; files upload by picking or dropping. ⌘K finds documents in the
drives that are on.

Share (a document's Share button, or Share… on a document or folder) is Otter Drive's dialog: add
people by email (suggested from the people you work with) as viewers or editors, notify them with a
message, change or remove anyone's access, leave something shared with you, and set general access
(restricted, or anyone with the link, viewing or editing). A shared drive's Manage members… adds
and removes its members the same way. Drive's links in an email (a shared link, a document, a
folder) open in Drive; a shared link adds what it shares to Shared with me first.

Text and Markdown (with the page beside it), CSV, TSV and Excel workbooks (a grid, every sheet)
edit in place: Edit, then Save makes a new version (a workbook keeps its values; formatting and
formulas aren't kept). An earlier version shown from the version menu becomes current again with
Make current.

Drive keeps a little on the device, as mail does: the lists last seen show at once (and stay when
Drive can't be reached) while they're fetched again, and text, tables and workbooks opened before
open from disk by version (the oldest go past 500 MB); on iPhone, images and PDFs too, a
folder's newest small documents are kept ahead as its list comes in, and videos play in the
system's player. Signing out of Otter clears it. What changes elsewhere (on another device, by
someone sharing, by an agent) shows at once, without a refresh.

Drive is your Otter account's: signed in to Otter, it's there, with no sign-in of its own (the
relay trades the Otter session for Drive's). Settings → Drive lists your
drives with a switch each: a drive that's off is hidden in Drive, can't be saved to, and is refused
to anything else asking (agents included). Each drive opens its own page there, as in Otter Drive: its
name (a shared drive's owner renames it), your access, its members, its storage (its owner
connects Amazon S3, Google Cloud Storage, Azure, Cloudflare R2 or any S3-compatible bucket, checks
it, replaces its keys, chooses where new uploads go, disconnects it), transferring it to a member,
and deleting it once empty. New shared drive… makes one; Agents shows the otterdrive CLI's setup and
your API keys (create, copy once, revoke). "Save to Otter Drive…" in a message's menu saves an
attachment, or the email as a page, into the drive you pick. Drive's session and the switches stay
on this device (this browser, on the web: Drive's API answers otter.otterware.app with a token,
never cookies).

| Feature                                             | Mac | Web | iPhone |
| --------------------------------------------------- | --- | --- | ------ |
| Drive workspace: drives, filters, search, documents | ✓   | ✓   | —      |
| Previews, versions, rename, archive, upload         | ✓   | ✓   | —      |
| Folders: new, rename, move, delete; sort; path      | ✓   | ✓   | —      |
| Download, move, new version, delete permanently     | ✓   | ✓   | —      |
| Documents in ⌘K                                     | ✓   | ✓   | —      |
| Share: people, roles, notify, link access, leave    | ✓   | ✓   | —      |
| Drive links in mail open in Drive                   | ✓   | ✓   | —      |
| Edit text, Markdown, CSV/TSV, workbooks             | ✓   | ✓   | —      |
| Make an earlier version current                     | ✓   | ✓   | —      |
| Drives on or off (Settings)                         | ✓   | ✓   | —      |
| Drive settings: name, members, storage, transfer    | ✓   | ✓   | —      |
| New shared drive, delete a drive                    | ✓   | ✓   | —      |
| API keys and CLI setup for agents                   | ✓   | ✓   | —      |
| Save an attachment or the email to a drive          | ✓   | ✓   | —      |

## Otter Accounting

Implementation boundaries and removal steps: [Otter Accounting feature guide](integrations/otter-accounting.md).
On Mac, Linux and web; not on iPhone. It is a Lab, and may not stay: **Settings › Labs ›
Accounting** makes it available, then **Settings › Modules** turns it on (it is listed there as
Optional). Off, it is nowhere: not in the rail, ⌘K, Mail's "Send to Accounting" or the agents'
tools. The Lab shows on nightly builds and development runs, not on stable ones.

Accounting is a workspace beside Mail, Calendar, Drive and Agent (its mark in the rail, ⌘K's
"Open Accounting", `/accounting/<workspace>.<account>/<entry>`). It is your Otter account's, with
no sign-in of its own (the relay trades the Otter session for Accounting's).

- **Workspaces.** Personal, and any you add (a Holding, a flat), each with its own accounts,
  ledger, categories, history and exports: nothing in one counts in another. The sidebar's
  picker switches between them and makes a new one; a workspace is renamed, exported and (typing
  its name) deleted from its More menu or Settings → Accounting.
- **Accounts.** Bank accounts, savings, cards and cash, each with a currency, an opening balance
  and, for a bank's, its name and IBAN. The sidebar lists them with their balances (opening
  balance plus every entry), All accounts with the total per currency, and Uncategorized with
  how many entries have no category. An account is edited and archived from More.
- **The ledger.** Every entry of the place, a page at a time as it scrolls: its day, the
  merchant's name over the bank's own words, its category, account and amount (money in green,
  with a plus). Search finds words in merchants, counterparties, the bank's description,
  references, notes and tags, and an amount typed as one ("62,10"). Filters: a period (this
  month, last month, last 3 months, this year), a category with its subcategories, uncategorized,
  money in or out; sorted newest, oldest, highest or lowest. The foot shows how many match and
  their money in, out and net.
- **Categories.** Two levels, a new workspace starting with a set for its kind (a holding's are a
  company's). An entry's category is picked from a searchable list in its row; selecting several
  entries categorizes them at once. Categories are renamed, added and archived in Categories.
- **An entry.** Opens beside the ledger: its merchant (your name for it, beside the bank's
  description, which stays), category, note and tags; a split across categories, whose parts
  must add up to the amount; what the bank said (counterparty, their account, reference, value
  date, the statement it came from and that statement's own row); and its history.
- **Bank connections.** Banks are reached through Enable Banking, a licensed service, as an
  application that is your own: free for your own accounts, and no application of Otter's stands
  in. It is set up once for your Otter account, in Settings → Accounting or at your first Connect
  bank, and every workspace you own uses it: sign up there, add an application with the redirect
  URL shown, add your own accounts to it, and bring its ID and private key (pasted, or its .pem
  file). The key is checked with Enable Banking, kept sealed on the server (it syncs with nobody
  there), and never shown again; it can be replaced, or removed, which ends every connection
  made with it. A workspace someone shared with you connects through its owner's application,
  and says so when they haven't set one up. Then Connect bank (the sidebar, an account's More
  menu) lists a country's banks; picking one opens the bank itself, where you sign in and allow
  Otter to read the account, and the dialog closes when it's done. Read only: balances and transactions, never
  payments, and the bank's sign-in is never Otter's to see. The bank account feeds the ledger
  account with its IBAN, or a new one, with as much history as the bank gives; after that it is
  synced four times a day, each sync asking again for the last week so nothing booked late is
  missed and nothing is added twice (a line is known by the bank's own id). An account shows its
  bank and when it last synced, what the bank holds as pending above the ledger (not in it, and
  not in the balance), and when the bank's permission has ended or a sync failed, why, with
  Reconnect. More syncs now or disconnects, which ends the permission at the bank and keeps the
  entries. A holding's accounts are asked of the bank's business channel. On the made-up data a
  made-up bank stands in, and takes any application.
- **Importing a statement.** CSV, Excel or Belgian CODA, picked or dropped; read on the device.
  A table's columns are matched to the ledger's (date, amount or money out and in, description,
  counterparty, their account, reference, value date, the bank's id), guessed from headers in
  English, Dutch, French and German and corrected in place, with the date order, the decimal
  mark and whether money out is written positive; a CODA statement names its account. Before
  anything is added the lines are checked against the ledger: what it already holds is left out
  (a line a statement holds twice is kept twice), so overlapping statements and a repeated
  import add nothing twice.
- **Proof.** An entry's Proof holds its receipts and invoices: Add a file (any kind, up to 25
  MB), open it as the app opens an attachment, detach it. One file can be on several entries (an
  invoice paid in instalments) and an entry can hold several. A file is kept once per workspace
  by its content: adding it again, or forwarding the same receipt twice, makes no second copy.
  An entry with none can be marked Still missing or None needed; rows with proof show a
  paperclip, and No proof filters to the entries that have none and nothing said about it.
  In Mail, a message's "Send to Accounting…" keeps one of its attachments, or the email itself
  as a page, in the workspace you choose, with a way back to the message: only that leaves the
  mailbox. It waits in Receipts to match (the sidebar) until it's put on an entry, from the
  entry's Waiting receipts or by matching. Attaching, detaching and removing are in the history
  and undo.
- **Matching receipts.** A waiting receipt can be given what it says: its total, the day on it
  and who issued it, typed in Receipts to match ("What it says…") or read by your own agent
  (below); Otter reads none itself. Otter then shows the entry it looks to be for: the same
  amount in its currency, booked from a week before that day to two months after, with no proof
  yet. Where several entries fit, the one that names the receipt's issuer; where that still isn't
  one entry, or two receipts want the same entry, it suggests nothing. Match puts the receipt on
  its entry, Match all does every suggestion as one change, and Undo takes it back.
- **Rules.** From an entry you categorized, "Always categorize like this…" makes a rule: the
  words to find in the bank's description or counterparty (whatever their case), and the category
  and merchant's name to give. Before it exists it is tried against the ledger: how many entries
  match, how many have no category, and the newest of them; it can decide those now as well. A
  rule then decides new lines as they are imported or entered, the oldest rule first, and never
  what someone decided by hand: changing a rule's category on an entry takes the entry from the
  rule. The entry says which rule decided it; Rules lists and removes them (what a rule decided
  stays); creating one, with all it decided, is one Undo.
- **Transfers.** Money that left one of your accounts as the same amount reached another within
  three days is offered as a transfer (Transfers to pair in the sidebar: one at a time, or all).
  Paired, the two entries are one movement: neither is spending nor income, they need no
  category, and the foot's totals leave them out and say how many. An entry opens to its other
  side and can be unpaired. Where the other account has no statement (cash from an ATM into your
  wallet), "It's a transfer…" on the entry adds that side to the cash account and pairs them.
- **Money owed.** Someone the workspace settles up with (the sidebar's Money owed): an employer
  or client who pays expenses back, a holding's owner (what they put in and take out), a loan,
  or anyone else. An entry is put on them from its panel (Owed), where "Someone new…" makes one
  for it; what's on someone adds up to what is owed, whichever way: money that left is owed to
  you, money that came in is owed by you, and the sidebar and the title say which ("Owes you
  €396.60", "You owe…", "Settled"). Opening someone shows their entries. An entry that is owed
  isn't left to categorize (it can still have a category), shows "Owed · who" in its row, and
  the CSV export has an Owed column. Someone is renamed, archived and restored from Edit; putting
  an entry on, taking it off and every edit are in the history and undo. Only whole entries: an
  entry can't be part owed yet (a dinner you paid for four). Not there: the accountant's export
  published to a shared Drive folder.
- **Forecast.** Forecast (the sidebar; `/accounting/<workspace>.forecast`) is what Otter expects,
  none of it in the ledger. It finds what recurs in the last two years of entries: the same payee
  in the same account at an even rhythm (weekly, every two weeks, monthly, every three months,
  yearly), needing three of them (four for weekly; two for yearly, when they were the same bill),
  three gaps in four on the rhythm, and the last one recent enough that it hasn't stopped. A
  subscription whose price went up is still one series; a salary is told from the same
  employer's reimbursements by its amount; a bill that varies is expected at what it has lately
  been, marked "about". Each series shows its rhythm, account and when it was last seen;
  "Not recurring" stops expecting one (and Expect again, or Undo, brings it back). Expected lists
  every occurrence of the next two months by date with the account's balance after it, what
  goes out before what comes in on the same day; one that was due and hasn't come is expected
  still, once, marked with when it was due. Transfers between your accounts move each account's
  balance and are named by where they go, but are neither payday nor the month's spending. Left
  until payday is an account's balance less everything expected before its next recurring
  income. Recurring this month is what has gone and come of it against all the month expects.
  When what is expected takes an account below zero, Forecast says which day and how far, and
  its row in the sidebar carries a warning; a card's balance is never called short. Not there:
  expected entries in Calendar, and a notification when an account runs short.
- **Entries by hand.** Add entry (the sidebar, the title bar, ⌘K) for cash: money out or in, an
  amount, what for, the account (the wallet first), the day and a category. A manual entry is
  edited and deleted; a statement's line never is. Made while Accounting can't be reached, it is
  kept on the device, shown as waiting, and sent once when it can.
- **Undo and history.** Every change says so with Undo. History lists every change to the
  workspace, newest first, each undone or redone from there; undoing a bulk edit leaves alone
  what has been changed again since.
- **Export.** The entries shown, as CSV (a split as a row per part); or the whole workspace, its
  accounts, categories, entries with their statements' rows and its history, as JSON.
- **⌘K** finds entries in every workspace and opens them.
- **Agents** (the ones the app runs: Claude, Codex) read the ledger with `list_ledger_accounts`
  and `search_ledger_entries`, and read your receipts for you: `list_receipts_to_match`,
  `get_receipt` (the file itself) and `describe_receipt`, which notes what one says and asks you
  first. `get_ledger_forecast` gives them the forecast, and
  `list_ledger_accounts` says who owes what (`search_ledger_entries` can list one person's). Nothing else lets an agent change the ledger: matching stays yours.

Accounting keeps a little on the device: the lists last seen (not searches) show at once and stay
when it can't be reached. Signing out of Otter clears them.

## Chats

Agents and their chats are the Otter account's: every chat, whatever agent ran it, reads the
same on every device, with the conversations, drafts, pages and files it used and made. The
relay keeps every turn (an image you sent as a small thumbnail, the image itself only with the
agent; a turn over a megabyte gives up its steps' long outputs), and each device keeps a copy it reads from, so nothing waits on the network; a
reply that streams reaches the other devices as it's written. Without an Otter account there are
no agents. Claude and Codex run on one Mac: their
chats read the same everywhere and continue on that Mac. On iPhone the chats are in
[Otter Agents](#otter-agents-iphone); Otter Mail has none, and sends mail there.

| Feature                                                                                        | Mac                 | Web                  | iPhone |
| ---------------------------------------------------------------------------------------------- | ------------------- | -------------------- | ------ |
| Agent in the resizable right panel (⌘E), with the mail on screen as context                    | ✓                   | ✓                    | —      |
| Bottom bar: minimized chats as tabs (working, waiting, finished), Agent                        | ✓                   | ✓                    | —      |
| Chat history from the bottom bar                                                               | ✓                   | ✓                    | —      |
| AI workspace (Agent in the rail): recent chats, the chat, its tabs                             | ✓                   | ✓                    | —      |
| Chats sorted like T3 Code's: Snoozed, Settled (synced); auto-settles after N quiet days        | ✓                   | ✓                    | —      |
| Drag a chat to pin it (in order), settle, unsettle or wake it; sweep Settle over several       | ✓                   | ✓                    | —      |
| Open the panel's chat in Agents (⌘⇧E, and back)                                                | ✓                   | ✓                    | —      |
| Tabs: conversations and drafts it was given, read or made; files                               | ✓                   | ✓                    | —      |
| Tabs: pages it read, events it made, links clicked in it                                       | ✓                   | — (links: a new tab) | —      |
| The tab showing is the next message's context                                                  | ✓                   | ✓                    | —      |
| Tabs: reorder by dragging, Control + Tab for the last one, × closes                            | ✓                   | ✓                    | —      |
| Chat details (also in the agent panel): agent, session, Scheduled tasks, what it made and read | ✓                   | ✓                    | —      |
| Chat details beside the chat when there's room, else a popover; ⌘F finds in the chat           | ✓                   | ✓                    | —      |
| Kept by the Otter account: chats, every turn, tabs; replies stream to every device             | ✓ (offline: queued) | ✓                    | —      |
| Claude and Codex chats: read everywhere, continued on their Mac                                | ✓                   | ✓ (read)             | —      |
| Another agent's chat (Hermes, OpenClaw, varys): continued                                      | ✓                   | ✓                    | —      |
| ⌘K: go to a chat, new chat; Recently viewed                                                    | ✓                   | ✓                    | —      |

## Composing & sending

| Feature                                | Mac                                                                                                                               | Web      | iPhone                                                                                                      |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| New, reply, reply all                  | ✓                                                                                                                                 | ✓        | ✓                                                                                                           |
| Forward                                | ✓ (with attachments)                                                                                                              | ✓        | any message, with attachments (as plain text)                                                               |
| Cc / Bcc                               | ✓ / ✓                                                                                                                             | ✓        | ✓ / ✓                                                                                                       |
| From: pick the mailbox                 | ✓                                                                                                                                 | ✓        | ✓                                                                                                           |
| From: other addresses (aliases)        | Gmail: its "Send mail as"; IMAP: entered in Settings (suggested from its mail), synced; replies from the address mail was sent to | ✓        | Gmail: its "Send mail as"; IMAP: synced from the Mac and the web; replies from the address mail was sent to |
| From in an alias mailbox               | new mail and replies from its address; its signature, else the mailbox's                                                          | ✓        | ✓                                                                                                           |
| Contact suggestions (from cached mail) | ✓                                                                                                                                 | ✓        | ✓ (recipient chips)                                                                                         |
| Attachments (25 MB)                    | ✓                                                                                                                                 | ✓        | ✓ (Photos / Files)                                                                                          |
| Rich text (bold, lists, links, quotes) | toolbar and shortcuts: bold, italic, underline, size, color, links, nested lists (Tab, Shift+Tab), quotes, undo                   | ✓        | —                                                                                                           |
| Drafts                                 | one row per draft, autosaved, conflict-aware                                                                                      | ✓        | local autosave/recovery; mailbox save on close                                                              |
| Undo send (10 s)                       | ✓                                                                                                                                 | ✓        | —                                                                                                           |
| Send later                             | ✓ (on this device, while open; Outlook: by Outlook)                                                                               | ✓ (same) | —                                                                                                           |
| Signatures                             | Gmail: saved in Gmail; IMAP, Outlook: synced preference                                                                           | ✓        | ✓ (same)                                                                                                    |
| Handles mailto: links                  | ✓ (default mail app)                                                                                                              | —        | ✓ (default mail app; opens Compose, from the first mailbox)                                                 |

On desktop and web, Close saves work in Drafts. Minimize keeps an editor at the bottom, with two visible shortcuts and a menu for the rest. Saved minimized drafts return after restart. Float and Expand keep the editor and its attachments open. Discard in the composer offers Undo for ten seconds. A failed mailbox save can leave a local copy with Retry in Drafts. Drafts search includes To and Cc. Conversations offer unfinished replies alongside Start another reply.

Signature in the composer removes, restores or edits the sign-off for just that message. Reopening a draft respects the saved text, including a removed signature. Change the default in Settings → Accounts.

On iPhone, Compose sits at the bottom right, beside Search (hold it for your newest drafts). In a conversation, tap Reply at the
bottom right to reply to the sender (Reply all and Forward are in the ⋯ menu); Archive and Trash sit at the bottom left, in
the system's toolbar, and Star and the ⋯ menu at the top. Each message's own menu (touch and hold its sender) replies to or forwards that message. The
composer keeps what you type on this iPhone; closing it asks to save to Drafts, keep it on this iPhone or delete it.

Scheduled sends and snoozes work with Gmail, IMAP and Outlook on Mac and web. The queue is local to
that device/browser, survives restarts, and runs overdue actions when the app next opens. Outlook's
scheduled sends are the exception: Outlook holds them and sends them on time, with the app
closed; the queue only lists them, to cancel.
Snooze is available in the reader toolbar and a conversation's right-click menu.
“Scheduled & snoozed” appears only when the queue is nonempty and lists every mailbox's
pending actions: cancel a send to restore its
contents to Drafts, or return a snoozed conversation to Inbox early. A failed or interrupted
send stays there for review; check Sent before sending again, since delivery may be uncertain.
So does a send from the composer whose answer never came and that Otter couldn't find in
Sent ("May have been sent — check Sent before sending again."); its draft stays, and cancelling
restores nothing twice. Gmail sends the saved draft. IMAP sends the message and clears its
draft versions. Outlook submits a fresh copy with the recipients and attachments from the
composer, then removes the saved draft if it is still unchanged. For scheduled sends,
Outlook holds that outgoing copy until the chosen time.
These are Otter actions, separate from Gmail's own scheduled and snoozed folders.

## Search

| Feature                        | Mac                                                                                                     | Web | iPhone                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------- | --- | --------------------------------------------------------------- |
| Gmail: server search           | ✓ (all Gmail operators, paged; local when offline)                                                      | ✓   | ✓                                                               |
| IMAP: local search             | ✓ (in: from: to: subject: is: has: after: before: newer_than: older_than:)                              | ✓   | ✓                                                               |
| Outlook: server search         | ✓ (Outlook's search; from: to: cc: subject: has: after: before: newer_than: older_than: in: is: label:) | ✓   | ✓                                                               |
| Search chips / advanced search | ✓                                                                                                       | ✓   | chips: Unread, Starred (Flagged), Attachments, frequent senders |
| Search tabs in the sidebar     | ✓                                                                                                       | ✓   | —                                                               |

## Calendar invitations

| Feature                             | Mac                                                                                                                                            | Web | iPhone |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --- | ------ |
| Invitation card (what, when, where) | ✓                                                                                                                                              | ✓   | —      |
| Yes / No / Maybe                    | When it's in the mailbox's Google or Outlook calendar (they tell the organizer)                                                                | ✓   | —      |
| Add to calendar                     | Anything else (bookings, tickets, invitations not in a calendar), to the default calendar; never an email reply                                | ✓   | —      |
| Google's RSVP links in the body     | ✓ (answered in place)                                                                                                                          | ✓   | —      |
| Answers and replaced invitations    | One line each in the conversation ("You accepted"); the current card says what moved; answering moves the invitation to Trash, as Outlook does | ✓   | —      |

## Calendar

Calendar mode (its mark in the rail, G C, or "Open calendar" in ⌘K): every calendar
of every Gmail and Outlook mailbox side by side (its own, shared and followed: birthdays,
holidays), grouped by mailbox as Notion Calendar does. The default calendar wears its mailbox's
color, the others their color in Google or Outlook. IMAP mailboxes have none.

| Feature                                                                                                                                                                                                                                                       | Mac | Web | iPhone |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | --- | ------ |
| Day, week and month views; mini month and calendars in sidebar                                                                                                                                                                                                | ✓   | ✓   | —      |
| Kept on this device: any week it has synced draws at once, offline too; only changes are fetched (Google sync tokens, Graph delta), pushed through the relay with an Otter account, polled without one                                                        | ✓   | ✓   | —      |
| Show or hide each calendar with its eye (Google's unchecked ones start hidden), or a whole mailbox or team with its heading's (follows your Otter account); click one for its coming events in a drawer; right-click: color, make default, show only this one | ✓   | ✓   | —      |
| Calendar panel beside Mail, Calendar and Drive (the calendar button at the window's top right, or ⌘⇧C): the shown calendars' next 30 days; click an event to open it in Calendar                                                                              | ✓   | ✓   | —      |
| Followed and read-only calendars: looked at, not changed (no drag, read-only card)                                                                                                                                                                            | ✓   | ✓   | —      |
| New events on any calendar that takes them (picked in the card; the default first: click a calendar's square to make one of your own the default, never someone else's shared with you)                                                                       | ✓   | ✓   | —      |
| Event panel: title, time, place, notes edit in place; guests                                                                                                                                                                                                  | ✓   | ✓   | —      |
| Yes / No / Maybe on invitations, with a note; repeating ones ask: this event or all events                                                                                                                                                                    | ✓   | ✓   | —      |
| Online meetings: Google Meet, Teams, Zoom, Webex shown with Join and copy link (also links found in an invitation's text)                                                                                                                                     | ✓   | ✓   | —      |
| An event's notifications in its panel: add (at start to a day before; all-day: days before at 9:00) or remove; Google up to five, Outlook one                                                                                                                 | ✓   | ✓   | —      |
| Add a meeting to an event or new event: Gmail Google Meet, Outlook Teams (work and school); Meet comes off                                                                                                                                                    | ✓   | ✓   | —      |
| Draw or double-click a slot to create; drag to move; drag edge to resize                                                                                                                                                                                      | ✓   | ✓   | —      |
| New events repeat: every day, every weekday, weekly, monthly, yearly (from their start, no end)                                                                                                                                                               | ✓   | ✓   | —      |
| Delete an event (Delete key or the panel)                                                                                                                                                                                                                     | ✓   | ✓   | —      |
| Scroll sideways day by day; ‹ › and Today glide; any day can lead the week                                                                                                                                                                                    | ✓   | ✓   | —      |
| Teammates' calendars over yours, for now (⌘P to add, Esc to clear) or kept as teams (Save as team; a team's + and ⋯): each person a calendar to show or hide; Outlook with titles they share, Gmail busy times                                                | ✓   | ✓   | —      |
| Keys: ← → to step                                                                                                                                                                                                                                             | ✓   | ✓   | —      |
| Settings → Calendar (follows your Otter account): start of week, weekends, week numbers, declined events, 12 / 24-hour, a meeting on new events by mailbox                                                                                                    | ✓   | ✓   | —      |

## Contacts & avatars

| Feature       | Mac                                                                               | Web | iPhone                                                |
| ------------- | --------------------------------------------------------------------------------- | --- | ----------------------------------------------------- |
| Sender photos | Gmail: contacts → Gravatar → domain logo → initials; IMAP, Outlook: from Gravatar | ✓   | Gravatar → domain logo → initials (no Gmail contacts) |

## Notifications & live mail

| Feature                                                                                                                                                                                                                                                                                            | Mac                                              | Web                     | iPhone                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------- | -------------------------------------------------------------------- |
| New-mail notifications (Off / Inbox / All), click opens it                                                                                                                                                                                                                                         | ✓                                                | ✓ (browser)             | ✓ (verified APNs for connected Gmail, Outlook, IMAP; local fallback) |
| iPhone: new mail comes from its sender, as in Messages: their photo (or initial) with the app's icon on it, then the subject                                                                                                                                                                       | —                                                | —                       | ✓ (verified APNs alerts)                                             |
| iPhone: a new-mail alert goes once the mail is read or deleted elsewhere (a silent push from the relay for Gmail and Outlook; on opening the app for any mailbox)                                                                                                                                  | —                                                | —                       | ✓                                                                    |
| Mail for an alias mailbox: named after it, opens there                                                                                                                                                                                                                                             | ✓ (copies of one message: once)                  | ✓                       | ✓ (copies of one message: once)                                      |
| Sign-in codes in notifications                                                                                                                                                                                                                                                                     | ✓ (Copy & trash button; Linux: in the text)      | in the text             | —                                                                    |
| Agent notifications (Everything / Only when needed / Off), titled with the agent and its chat; Mac: Approve/Deny, answer and reply from the notification; in-app toast when Otter is focused elsewhere, quiet for quick (< 15 s) finished replies, auto-cleared when resolved or opened            | ✓                                                | ✓ (browser)             | — (Otter Agents)                                                     |
| Notifications say their module (`Mail · work`, `Claude · Trip`, `Calendar · work`) and stack apart; agents have their own sound                                                                                                                                                                    | ✓ (Mac: stacks and sound)                        | titles only             | —                                                                    |
| An agent's notification comes from the agent, as in Messages: its picture (an OpenClaw gateway's agent's own, its emoji or its kind's mark) with Otter's icon on it, and the chat's name                                                                                                           | ✓ (Mac, with the release's provisioning profile) | —                       | ✓ (Otter Agents)                                                     |
| Calendar reminders when each event says (its Google Calendar or Outlook notifications, or its calendar's defaults), on your own calendars that are shown (not a colleague's shared with you, a subscription or a teammate's); click opens the event (Settings → Calendar)                          | ✓ (Mac: a Join button for its call)              | ✓ (browser)             | —                                                                    |
| The next meeting in the menu bar, as text only, counting down (`Standup in 12m`, `· 25m left`), shown once it's within 12 hours (Settings: 1 to 24) and gone otherwise; its menu lists today's events left and tomorrow's, each opening in Calendar, today's calls with Join (Settings → Calendar) | ✓ (Mac)                                          | —                       | —                                                                    |
| Runs in the background with its window closed                                                                                                                                                                                                                                                      | ✓ (the Dock; Linux: a tray icon)                 | —                       | —                                                                    |
| Opens at login by default, in the background                                                                                                                                                                                                                                                       | ✓                                                | —                       | —                                                                    |
| Gmail push via relay                                                                                                                                                                                                                                                                               | ✓ (with an Otter account)                        | ✓                       | ✓ (WebSocket + verified APNs)                                        |
| Outlook push via relay (Graph subscription)                                                                                                                                                                                                                                                        | ✓ (with an Otter account)                        | ✓                       | ✓ (WebSocket + verified APNs)                                        |
| IMAP IDLE                                                                                                                                                                                                                                                                                          | ✓ (while running)                                | ✓ (while a tab is open) | while open; server watcher for connected APNs                        |
| Background sync                                                                                                                                                                                                                                                                                    | ✓ (15 s – 15 min, or manual)                     | ✓ (while a tab is open) | a background task, ≥ 15 min (with an Otter account)                  |
| Unread badge                                                                                                                                                                                                                                                                                       | Dock                                             | tab title, app badge    | app icon                                                             |

iPhone APNs alerts require a per-mailbox background-notification connection. Gmail uses a
server metadata grant; Outlook uses a separate basic-mail grant; IMAP uses an explicitly enabled,
encrypted server password. The server confirms arrivals and checks unread/folder filters before
sending. APNs receives only identifiers and a generic **confirmed new-mail** fallback. Sender,
subject and preview are fetched directly from the provider on the phone. No server mail cache or
notification-enrichment proxy is added. Grants permit metadata access (IMAP credentials normally
permit content); they are not end-to-end encrypted against Otter. Local alerts continue for
unconnected mailboxes. Watches/subscriptions renew on the server; Off/revocation/unlink stop future
routing. Apple delivery/enrichment remain best effort. Once Gmail or Outlook mail is read or deleted
elsewhere, the server tells the iPhones it alerted with a silent push, and they remove the alert;
iOS may hold such a push back, so the app also removes alerts for read mail when it opens. See [behavior and setup](../apps/otter-mail-mobile/README.md#verified-background-notifications).

## Offline & sync

| Feature                               | Mac                                | Web                    | iPhone                 |
| ------------------------------------- | ---------------------------------- | ---------------------- | ---------------------- |
| Local cache                           | SQLite, whole mailbox              | SQLite WASM on OPFS    | SQLite, whole mailbox  |
| Gmail: first sync                     | every row over IMAP, in seconds    | Gmail API, inbox first | Gmail API, inbox first |
| Bodies downloaded for offline         | ✓ (inbox first, then newest first) | — (fetched on open)    | — (fetched on open)    |
| New mail during a long sync           | ✓                                  | ✓                      | ✓                      |
| Changes applied at once, synced after | ✓                                  | ✓                      | ✓                      |

On iPhone, the bottom holds a pill with the mailbox's picture (tap for every mailbox), Search (a sheet that searches the mailbox shown, or another picked from its chip, opening on filters for unread, starred and attachments and the people who write most) and Compose, and under it four tabs: Inbox, Starred (Flagged), every folder and label (a sheet, with Sync now; the list's title opens it too) and Settings, which tuck away while you scroll down the list. Slide across the tabs to switch; touch and hold Inbox or Starred for its newest conversations. The list's ⋯ menu selects conversations or marks all as read; touching and holding a row selects it, and the bar becomes the selection's actions. With Otter Agents on the iPhone, Send to agent (beside Reply in the reader, and in its ⋯ menu; a message's menu, where it sends the text selected in the message when there is some; the selection's menu, for every conversation selected; a saved draft's composer) opens a new chat about that mail there.

## Settings & customization

| Feature                                                                                                          | Mac | Web | iPhone                                                                                              |
| ---------------------------------------------------------------------------------------------------------------- | --- | --- | --------------------------------------------------------------------------------------------------- |
| System / Light / Dark color scheme (iPhone: white light background, pitch-black dark background)                 | ✓   | ✓   | ✓                                                                                                   |
| One theme for light and dark mode. Margin also sets fonts and shapes                                             | ✓   | ✓   | —                                                                                                   |
| Inter, the same typeface in every app                                                                            | ✓   | ✓   | ✓                                                                                                   |
| App icon follows the build (stable, nightly or dev; iPhone: stable or dev)                                       | ✓   | ✓   | ✓                                                                                                   |
| Stable / Nightly update channel, selected in General and remembered on this computer (web: this browser)         | ✓   | ✓   | —                                                                                                   |
| Your own themes (T3 Code's editor): duplicate, edit, import/export                                               | ✓   | ✓   | —                                                                                                   |
| Panel animations                                                                                                 | ✓   | ✓   | —                                                                                                   |
| Root layout with inset panes by default or an edge-to-edge window                                                | ✓   | ✓   | —                                                                                                   |
| Contrast, glass opacity, font size, reading width                                                                | ✓   | ✓   | —                                                                                                   |
| Window glass: Liquid Glass behind the frame and sidebar (macOS 26; vibrancy before), as clear as Glass opacity   | ✓   | —   | —                                                                                                   |
| Full-width messages: content edge to edge, without the side inset (off by default)                               | —   | —   | ✓                                                                                                   |
| Collapsible day separators, on by default in every mail layout                                                   | ✓   | ✓   | ✓                                                                                                   |
| Message rows: Cards, or Full width (edge to edge with a line between; off by default)                            | ✓   | ✓   | ✓                                                                                                   |
| Overlay scrollbars in the mail panes and Settings, hidden when idle                                              | ✓   | ✓   | native                                                                                              |
| Unread mail: Bar (default), Dot, Color or Shade read; iPhone: a soft background                                  | ✓   | ✓   | ✓                                                                                                   |
| Keyboard navigation highlights rows; Enter opens (optional open with arrows)                                     | ✓   | ✓   | —                                                                                                   |
| Configurable delay before keyboard previews are marked read (2 seconds by default); clicks mark read immediately | ✓   | ✓   | —                                                                                                   |
| Mail layouts: Auto, Split view, Full inbox, set beside a preview of the list                                     | ✓   | ✓   | —                                                                                                   |
| Floating reader: move, snap, resize, minimize, expand                                                            | ✓   | ✓   | —                                                                                                   |
| Keyboard shortcuts, rebindable (incl. move to label), listed by module; `?` shows those that work where you are  | ✓   | ✓   | —                                                                                                   |
| Command palette (⌘K)                                                                                             | ✓   | ✓   | —                                                                                                   |
| Back and forward (Mac: title bar; web: browser's)                                                                | ✓   | ✓   | —                                                                                                   |
| Reset customized preferences to their defaults (General, Appearance, agent preferences, mailbox name/color)      | ✓   | ✓   | —                                                                                                   |
| Settings search (/ or ⌘F in Settings)                                                                            | ✓   | ✓   | —                                                                                                   |
| Settings → Modules: enable or disable rail modules (including opt-in modules)                                    | ✓   | ✓   | —                                                                                                   |
| Settings → Labs: beta and alpha experimental toggles and selects                                                 | ✓   | ✓   | —                                                                                                   |
| Changelog (opens the site's, from ⌘K and Settings' ? menu)                                                       | ✓   | ✓   | —                                                                                                   |
| Preferences synced through the Otter account                                                                     | ✓   | ✓   | ✓ (color scheme, advance, mailboxes, notifications, languages, signatures, list and message layout) |

## Support

| Feature                                                                      | Mac | Web | iPhone |
| ---------------------------------------------------------------------------- | --- | --- | ------ |
| Bug or feature feedback, platform selection, and GitHub issue review         | ✓   | ✓   | —      |
| Anonymous diagnostics and export for a coding agent                          | ✓   | ✓   | —      |
| Open a support investigation in an installed Claude / Codex terminal session | ✓   | —   | —      |
| Return local-agent drafts and findings to the report preview                 | ✓   | —   | —      |
| Download diagnostics as a file and import an agent's Markdown draft          | ✓   | ✓   | —      |
| Error reports and tracing (Sentry), off in Settings → General                | ✓   | ✓   | ✓      |
| Anonymous usage analytics (PostHog), opt-in: setup, Settings → General       | ✓   | ✓   | ✓      |
| Open-source licenses (Settings → General, About; Settings on the iPhone)     | ✓   | ✓   | ✓      |

The support playbook covers diagnosis, duplicate detection, issue review, and
optional fix PRs. See [support.md](support.md); error reports, [error-reports.md](error-reports.md);
usage analytics, [analytics.md](analytics.md).

## Agents

| Feature                                                                                                                                                                                                                                                                  | Mac                                                                     | Web                                           | iPhone                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Providers                                                                                                                                                                                                                                                                | Claude, Codex, Hermes, OpenClaw, varys                                  | Hermes, OpenClaw, varys                       | — (Otter Agents: Hermes, OpenClaw, varys)                                                                               |
| Chat, models, steer / stop, tool approval, history                                                                                                                                                                                                                       | ✓                                                                       | ✓                                             | —                                                                                                                       |
| The agent picker: who a chat talks to, each agent with its name and picture (an OpenClaw gateway's agents each on their own), then the model for an agent with several                                                                                                   | ✓                                                                       | ✓                                             | — (Otter Agents: ✓)                                                                                                     |
| History lists a Hermes server's own Otter sessions, and its others (Slack, Telegram…) only when asked                                                                                                                                                                    | ✓                                                                       | ✓                                             | — (Otter Agents: ✓, On your agents)                                                                                     |
| Select and copy chat text                                                                                                                                                                                                                                                | ✓                                                                       | ✓                                             | —                                                                                                                       |
| Cite part of a reply or of a file it made (PDFs too), with a comment                                                                                                                                                                                                     | ✓                                                                       | ✓                                             | —                                                                                                                       |
| Changes after each agent turn, linking to results                                                                                                                                                                                                                        | ✓ (Otter tools)                                                         | —                                             | —                                                                                                                       |
| Turn an agent off                                                                                                                                                                                                                                                        | ✓                                                                       | ✓ (each)                                      | —                                                                                                                       |
| Chat about a conversation (pointers, not mail)                                                                                                                                                                                                                           | ✓ (also selections, quotes)                                             | ✓                                             | Send to agent: a new chat in Otter Agents (a conversation or several selected, a message, selected text, a saved draft) |
| Attach images and files to a chat                                                                                                                                                                                                                                        | ✓                                                                       | ✓                                             | —                                                                                                                       |
| Assistant progress messages retained in the work toggle                                                                                                                                                                                                                  | ✓                                                                       | ✓                                             | —                                                                                                                       |
| A run as in T3 Code: everything in view while it works, "Working for" at its top and "Thinking" at its end; once done, folded under "Worked for", with "Continued for" after each steer                                                                                  | ✓                                                                       | ✓                                             | —                                                                                                                       |
| What an OpenClaw agent left running after its reply, as in T3 Code: "Running · Watch the release" in the chat list and at the chat's end, with each command's title and time                                                                                             | ✓                                                                       | ✓                                             | — (Otter Agents: ✓)                                                                                                     |
| Click sent context pills to reopen a conversation                                                                                                                                                                                                                        | ✓                                                                       | ✓                                             | —                                                                                                                       |
| Preview images and files linked in agent replies                                                                                                                                                                                                                         | ✓ (local Claude/Codex files, OpenClaw session files, inline/web images) | ✓ (OpenClaw session files, inline/web images) | —                                                                                                                       |
| Queued follow-ups                                                                                                                                                                                                                                                        | ✓                                                                       | ✓                                             | —                                                                                                                       |
| Fork a chat from a reply (OpenClaw)                                                                                                                                                                                                                                      | ✓                                                                       | ✓                                             | —                                                                                                                       |
| Talk with the agent: a call in the chat, live both ways, the agent's work going on in the chat meanwhile; what's said is kept in the chat (OpenClaw, when its gateway has a realtime voice: GPT-Live)                                                                    | ✓                                                                       | ✓                                             | — (Otter Agents: voice mode)                                                                                            |
| Watch the agent's browser live (OpenClaw)                                                                                                                                                                                                                                | ✓                                                                       | ✓                                             | —                                                                                                                       |
| Scheduled tasks of every agent (under New chat in the Agents sidebar): by how often, what each last said, find, create, edit, pause, run now, delete, past runs; results to Otter, any channel the agent has, or a webhook (OpenClaw; Hermes and varys: to Otter or not) | ✓                                                                       | ✓                                             | —                                                                                                                       |
| How an OpenClaw gateway's agents run, set on the gateway from Settings: model, fallbacks, thinking, fast mode and utility model, its defaults and each agent's own; each agent's name and picture; a scheduled task's own model, or its agent's                          | ✓                                                                       | ✓                                             | —                                                                                                                       |
| Take control of the agent's browser (OpenClaw)                                                                                                                                                                                                                           | ✓                                                                       | ✓                                             | —                                                                                                                       |
| See the agent's pointer in its browser (OpenClaw)                                                                                                                                                                                                                        | ✓                                                                       | ✓                                             | —                                                                                                                       |
| Mail tools (Claude, Codex on Mac; OpenClaw while the app is open)                                                                                                                                                                                                        | ✓ (every mailbox)                                                       | —                                             | —                                                                                                                       |
| Calendar tools (Claude, Codex on Mac; OpenClaw while the app is open)                                                                                                                                                                                                    | ✓                                                                       | —                                             | —                                                                                                                       |
| Theme tools: make, change and wear themes                                                                                                                                                                                                                                | ✓                                                                       | —                                             | —                                                                                                                       |
| Tools for other agents on the Mac (MCP, token)                                                                                                                                                                                                                           | ✓ (Claude Code, Cursor, …)                                              | —                                             | —                                                                                                                       |

Claude and Codex get Otter's own tools (an MCP server in the Mac app's backend), so they
need no mail CLI: search, read and sort mail, download attachments, save drafts and send, in
any mailbox (Gmail, IMAP or Outlook), and list, add, change and answer events in Google Calendar or Outlook's calendar. A tool
that changes a mailbox asks first unless the chat has full access; drafts don't ask. They can
also make a theme or change one of the user's own, and wear a theme; a built-in never changes
(changing one makes a copy, worn in its place).

An OpenClaw agent gets the same tools, Otter's browser included, from the Otter plugin on its
gateway: the app open on one of the user's devices asks the plugin for calls (`otter.tools.next`,
a long poll) and runs each as Claude's would, asking in the chat before a change; the Mac runs
what the web app can't (the browser). They're offered only on turns the gateway owner sent, and
only while a device is there.

OpenClaw connects to the user's gateway over its WebSocket, as OpenClaw's own apps do (usually
`wss://<computer>.<tailnet>.ts.net`, with Tailscale Serve). Each OpenClaw agent you add, on each install, is a device with its own
key: a setup code from `openclaw qr` (or the gateway token) introduces it once, the user
approves it on the gateway (`openclaw devices approve`), and Settings › Agents walks through
those steps. It asks for what OpenClaw's own apps hold, `operator.admin` included,
so the gateway counts what you send as the owner's: the agent uses your paired devices (its
`nodes` tool: a Mac's shell, screen and computer use) for what you ask in Otter. Each device pairs on its own (the agent itself, its gateway, its token and its name and picture follow the Otter account; the device's key and pairing stay on the device); a Hermes agent's connection, its key included, follows the account whole. The web app also
needs its site in the gateway's `gateway.controlUi.allowedOrigins`. Each chat is a gateway
session, so the gateway's other conversations can be resumed; the gateway's agents are the models
to pick, each with its picture (or emoji) from the gateway, which also marks its chats (title,
tabs, history; other providers' chats show the provider's mark) on Mac and web. Replies, tool steps, steering and command approvals come through; it works on mail with
its own skills. An agent with full access has it on the gateway too: each message sets its session's
permission mode, so commands and changes to OpenClaw's own setup go ahead without asking. Supervised
takes that back, and the gateway's own settings decide again. A run belongs to the gateway, not the app: when the connection drops it's
followed again on the next one (on waking, one that went quiet while the Mac slept is replaced
at once), and a chat whose reply was cut off by quitting picks the run up
on the next launch, showing what it did meanwhile and streaming the rest (the chat says so while
the gateway is out of reach). The token and device key stay on the device. The iPhone pairs the
same way (Settings › Agents, scanning the gateway's pairing QR code or pasting a setup code). Its resolved gateway agents are nested there, with individual switches on this iPhone; turning one off removes it from new-chat and scheduled-task choices and pauses writing in its existing chats. A chat whose OpenClaw connection was removed can use Reconnect agent to choose its replacement: the session must exist on that gateway, and its messages and session stay. The iPhone picks a reply back up when it comes back to the
foreground or is opened again. A look at another app keeps the connection, and the reply
streaming, for 25 seconds; a connection that stops answering (the network changed, the phone
slept) is found by a ping within seconds and replaced. When OpenClaw stops to ask something (its `ask_user`), the
question takes the composer's place, with its options and room for an answer of your own. A
device paired with fewer permissions asks the gateway for full access from Settings › Agents. A message
sent while it works steers the run, or, when the runtime can't take it mid-turn, runs right after
it, and the chat follows that too. When the agent hands off to wait for its subagents
(`sessions_yield`), the turn waits with it and shows the reply their completion brings, also
after a relaunch. A reply the agent writes on its own later (a background command or subagent
finishing, a scheduled job) appears in its chat as a turn of its own, including those written
while the app was closed. Tool steps show the tool's output.

Otter is also an OpenClaw channel, `otter` (the gateway plugin in `extensions/openclaw/gateway`,
set up from Settings › Agents › OpenClaw on Mac and web). What an agent delivers to it (a
scheduled job's `--announce --channel otter --to chat:new`, the message tool, a forwarded
approval) is kept on the gateway, in the chat it names, and notifies when no window is in front. The plugin sends the relay only a pointer (which agent, which
session, an approval's or question's id) and, for the iPhone's alert, the chat's title and the
agent's name, never the text, with a token made in Settings; the relay passes it to the
account's open devices, which read the delivery from the gateway.
When a run ends in one of Otter's chats, the plugin (0.2.7) tells the relay that too, which only
pushes it to Otter Agents on the iPhone.
Like Slack's threads and channel posts, a delivery either goes to one of Otter's chats
(`--to chat:<session key>`, kept in that session) or starts a new chat each time
(`--to chat:new`, named for its scheduled task and day: "Morning brief · Sat, Nov 8", or by what an agent's message
opens with); those are the only targets (what's sent to the owner, `otter:owner`, starts a chat
too). A chat no device has yet starts one. It needs no pointer: Otter looks for the chats agents
opened in the last day whenever it connects, and when the gateway says one changed. One you
deleted stays deleted. A chat open in the app also catches up when the gateway says its session changed,
so a scheduled job's result written straight into it shows up without a pointer. Each chat
remembers how far it has read its session (by the gateway's row numbers), so what arrived while
no device was looking shows up, in its place, even after you've written in the chat since; a
chat read for the first time catches up on the day's deliveries. What no
message of yours started carries a one-line header: "Scheduled · Morning brief · 9:00 AM" (its
schedule on hover, while the job exists; a finished one-shot is just "Scheduled"), only when the
gateway records that the scheduler wrote it, or "From Rowan" for what an agent sent with its
message tool, linked to the chat it sent it from when you have it. One the gateway says nothing
about is "Sent to you". Its notification names the scheduled task.
What another chat's agent asks of this one (`sessions_send`, or the task that opened a child
session) shows on the agent's side, never as your message: "From Rowan" and the first line, over the
run it started or where it joined one going. A click opens all of it, and the name opens that chat.
The gateway's own traffic between sessions (a subagent reporting back) stays out.
A chat's details list the chats that started it and that it started ("Related chats"), with what each
is doing as the gateway has it: Working, Waiting, Failed or Stopped. Opening one that has no chat here
makes it one, and a run going in it is followed. Helpers an agent hides, scheduled runs and sessions
this device can't see aren't listed. "Find on your agents…", under the chats' filter (the iPhone's
"On your agents"), lists every agent's chats that aren't here yet.
OpenClaw keeps a delivery only among its sender's own chats, so the plugin refuses one to another
agent's chat, which would be lost, and tells the agent to use `sessions_send`.
Something new from the agent in a settled or snoozed chat (a scheduled task still running) brings
the chat back. An agent's main session, where OpenClaw reports its background work, is "Main chat"
unless you name it, never a reminder or task that once reached it. A notice the gateway writes there
itself (an automation it paused) notifies and shows in the chat as "Notice", but doesn't bring the
chat back or mark it unread. What the agent sends there, and what you write, does.

With the plugin installed, what you send goes through it, as a message on the `otter` channel
from its owner (`otter.chat.send`, which needs full access) instead of `chat.send`, once
Settings › Agents › OpenClaw's "Send as the gateway's owner" adds `otter:owner` to the gateway's
`commands.ownerAllowFrom` (and `plugins.entries.otter.hooks.allowConversationAccess`, so the
plugin can tell the agent, in an Otter chat, about these targets). Scheduled tasks made from a
chat then deliver back to it over the channel. Without the plugin, or before that, sends stay
`chat.send`. Neither lets the agent change a scheduled task another chat made (or
one with no recorded owner): OpenClaw allows that to a channel owner only on channels it ships or
installs from its catalog, and to its own apps. The agent asks Otter instead (`update_scheduled_task`,
one of the tools the plugin lends): the app changes its prompt or the tools its runs may use, over
its own connection, as the user, after asking in the chat unless it has full access, and only from a chat, never from a scheduled
run.

Hermes connects to its API server (port 8642, usually served on the tailnet), with its
`API_SERVER_KEY`, and the connection follows the Otter account. Each chat is a Hermes session,
which Hermes names itself from the first message (renaming a chat in Otter renames the session),
and each message is a run in it (`/v1/runs`), which belongs to Hermes, not the app: the reply is
followed over the run's event stream, picked up again from where it was when the connection
drops, and from its start on the next launch when the app quit during it (this device keeps the
run's id for a day; another device shows what the session holds). Replies, tool steps, steering,
stopping and command approvals (also answered elsewhere) come through.

Otter is also a Hermes platform, `otter` (the plugin in `extensions/hermes/gateway`, set up from
Settings › Agents › Hermes on Mac and web). What Hermes sends to it (a scheduled task's
`deliver: otter`, its send_message tool) is kept on Hermes as a session of its own (`otter:new`, a
new chat each time) or in the chat it names (`otter:<session id>`), and the plugin tells the
relay only a pointer, as OpenClaw's does, so the account's devices read it at once. What Hermes
writes into one of your chats on its own (a delivery to it, a background task finishing) shows up
there as a turn of its own, also when no device was looking (each chat remembers how far it read
its session). Without the plugin, a scheduled task whose results stay on Hermes
(`deliver: local`) brings each run that said something (not `[SILENT]`) to Otter as a new chat,
read once a minute. Either way the chat is "Morning brief · Sat, Nov 8", with the
"Scheduled · Morning brief" header and a notification. The Scheduled page sends a task's results
to Otter (through the plugin when Hermes has it), to another of Hermes's connected platforms
(Telegram, Slack…, to a chat you name), or leaves them on Hermes (Otter's own setting, synced
with the account: Hermes has no "nowhere"). Its past runs are its cron sessions, each with its
transcript.

varys connects to the user's varys agent (usually on the tailnet, with Tailscale Serve) through its
SDK (`@generalpursuit/varys`), with an app grant that works as you. An app code made in varys
(Settings → Sharing & access → Connect an app: Works as you, the Chat client preset) pairs each
device on its own, so each has a grant of its own, listed in varys; disconnecting ends it there (or
says to remove it in varys, when varys can't be reached). The token stays on the device, and
Settings › Agents walks through the steps. The desktop, web and iPhone composers upload
attachments to varys before sending the message. The composer's model picker lists the models the owner's
logins in varys can use (with their reasoning levels and fast mode), marked with the owner's
default; a pick is that chat's thread's model, set when it starts and again when you pick another,
and never changes the owner's default. A grant paired before the Chat client preset could read
settings shows varys alone, and pairing again unlocks the picker. Each chat is a varys thread, and
each message goes with the chat's request id (sent twice, it's taken once); its turn is followed
over varys's Live socket, which picks it up again after a dropped connection, and from its start on
the next launch when the app quit during it. Replies, tool steps (titled with varys's own
summaries), steering, stopping, approvals (once, or for the rest of the thread where varys offers
that) and questions (answered in words) come through, also when answered elsewhere; a run that
stops to ask waits for your answer, and the work it goes on with is the same turn, also in a run
varys started itself. varys's skills are offered in the composer, and a picked one is named in the
message ("Use the skill `invoices`."), as varys reads it. The mail a message is about goes as it
does to every agent: pointers in the message (account, subject, sender, thread and message ids),
never the mail itself; varys reads it through its own mail connection, as Hermes and OpenClaw do
with gog. A run varys starts in a chat (a routine reporting into it, with the routine's "Scheduled"
header) shows up there as a turn of its own, and what it wrote while no device was looking is
caught up on; a routine's run in a thread of its own is a new chat ("Invoices · Mon, Nov 9"), with
the "Scheduled" header, also when the relay is the first to say so, and varys's threads list a
routine's as "Scheduled · Invoices". Its routines are on the Scheduled page: create and edit (on a
cron schedule in a time zone, or every so often; one started by new mail shows, and is edited in
varys), pause, run now and past runs, with results to Otter or left in varys (Otter's own setting),
and delete (a built-in one is paused instead). With the Otter account, each device's grant names
Otter's relay itself when it connects (an agent channel of the account's, which goes with the grant
on disconnecting), so varys tells the account's devices which thread to read, never what's in it,
and they catch up. Forking a chat isn't there yet, and deleting a chat leaves its thread in varys,
where deleting is for your own devices.

On iPhone, varys pairs the same way in Otter Agents (Settings › Agents, with the pairing link or
the address and code), each varys agent its own grant, its token in the Keychain. Mail sent to it from Otter Mail goes as pointers, as
for the other agents (account, thread, subject, sender, message ids), and varys reads the mail
through its own mail connection.

Other agents on the Mac (Claude Code or Codex in a terminal, Cursor, …) get the same tools from
that server while the app is open, with a token made in Settings › Agents (its address stays the
same from launch to launch). Each token is read only, safe or full access, and nothing asks
again: safe is anything that can be undone (archive, label, trash, drafts), never
sending mail or invitations or deleting for good. Agents that run in the cloud (Langdock,
claude.ai connectors) can't reach a server on the Mac.

## Otter Agents (iPhone)

A second iPhone app (`apps/otter-agents-mobile`): the Agent mode on its own, laid out like T3 Code's
phone app. It has no mail; its chats and settings are the Otter account's, the same as every
other app's. What the Mac and web apps' chat does, and whether Otter Agents does it:

| Feature                                                                                                                                                                                              | Otter Agents                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chats synced through the Otter account: list, transcripts, what each used and made                                                                                                                   | ✓ (a chat's turns are read when it's opened, then kept)                                                                                                                                                                                                                                                                                                    |
| Shelves: unsent drafts, pinned, active, Snoozed, Settled (10, then more); settles in 7 days (not the Mac and web Auto-settle setting)                                                                | ✓ (chips: Active, Snoozed, Settled)                                                                                                                                                                                                                                                                                                                        |
| Start a chat, go back to a recent one (⌘K's Recently viewed)                                                                                                                                         | ✓ (the ask bar over the tabs; touch and hold a tab for its newest chats, tasks or agents)                                                                                                                                                                                                                                                                  |
| New Chat from Shortcuts, Siri or the Action Button                                                                                                                                                   | ✓ (an App Shortcut: opens a new chat with the selected agent, ready to type)                                                                                                                                                                                                                                                                               |
| Pin, snooze (presets), settle, wake, unsettle, rename, regenerate title                                                                                                                              | ✓ (swipe, or touch and hold for a preview; select several to settle, read or delete; Undo after settling)                                                                                                                                                                                                                                                  |
| Delete a chat                                                                                                                                                                                        | ✓ (asks first)                                                                                                                                                                                                                                                                                                                                             |
| Search: titles, then messages                                                                                                                                                                        | ✓ (messages of chats opened on this iPhone)                                                                                                                                                                                                                                                                                                                |
| Filter the list by agent (each OpenClaw agent its own)                                                                                                                                               | ✓ (in ⋯)                                                                                                                                                                                                                                                                                                                                                   |
| Row status: Needs your approval, Has a question, Working, Failed, new                                                                                                                                | ✓ (in the last message's place: approval, question, failed, lost, compacting, waiting, working with its clock and queue, draft; unread dot; mark read or unread)                                                                                                                                                                                           |
| The agents' own sessions that aren't chats yet                                                                                                                                                       | ✓ (On your agents: a Hermes server's own Otter sessions, Show all for the rest)                                                                                                                                                                                                                                                                            |
| Several chats running at once                                                                                                                                                                        | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Markdown: headings, lists, tables, quotes, code blocks, images, links                                                                                                                                | ✓ (code blocks have Copy; links open in the app, a Gmail message's in Otter Mail when it's installed; a file or image on OpenClaw's gateway is read from it)                                                                                                                                                                                               |
| Work log: steps by kind, output as json or text, grouped by integration, folded by default, live too                                                                                                 | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Context compaction rows                                                                                                                                                                              | ✓                                                                                                                                                                                                                                                                                                                                                          |
| What the agent changed (drafts, conversations, labels, events)                                                                                                                                       | listed; opening one is for an app with the mail                                                                                                                                                                                                                                                                                                            |
| Scheduled results and messages the agent sent itself                                                                                                                                                 | ✓ (read from the agent when its chat opens, or when it tells the relay)                                                                                                                                                                                                                                                                                    |
| Approvals and questions of a run this device didn't start (a scheduled task's)                                                                                                                       | ✓ (OpenClaw)                                                                                                                                                                                                                                                                                                                                               |
| Copy a message, its time                                                                                                                                                                             | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Errors in words, Retry                                                                                                                                                                               | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Stop                                                                                                                                                                                                 | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Queue or steer a follow-up (the account's setting); the opposite for one message                                                                                                                     | ✓ (touch and hold Send)                                                                                                                                                                                                                                                                                                                                    |
| Queued messages: send now, edit in the composer, remove                                                                                                                                              | ✓ (a sheet from the working capsule)                                                                                                                                                                                                                                                                                                                       |
| Approvals: once, for this chat, always, deny, stop the agent                                                                                                                                         | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Questions: options, several, your own words, skip; secrets left to the agent's app                                                                                                                   | ✓                                                                                                                                                                                                                                                                                                                                                          |
| A turn the app left, picked up again                                                                                                                                                                 | OpenClaw, varys (Hermes ends with the app)                                                                                                                                                                                                                                                                                                                 |
| OpenClaw: a turn that hands off to subagents waits for the reply they bring                                                                                                                          | ✓ (the capsule and the row say Waiting, with the subagent's name; Stop ends it)                                                                                                                                                                                                                                                                            |
| Talk with OpenClaw: a call, live both ways, the agent's work going on in the chat meanwhile; what's said kept in the chat                                                                            | ✓ (voice mode in the chat, from the composer's voice button; keeps going with the screen locked)                                                                                                                                                                                                                                                           |
| Attachments: 10 a message, images to 10 MB, files to 50 MB                                                                                                                                           | ✓ photos, camera, files, paste (in the message, or from ＋); sent images as thumbnails, tap to see bigger (not varys)                                                                                                                                                                                                                                      |
| Skills with `/`                                                                                                                                                                                      | ✓ (Hermes, varys)                                                                                                                                                                                                                                                                                                                                          |
| Cite a selection of an answer, with a comment                                                                                                                                                        | ✓ (swipe a paragraph or message right to reply to it, or Reply in a selection's menu; no comment field)                                                                                                                                                                                                                                                    |
| Agent picker: each agent by its picture and name (an OpenClaw gateway's agents each their own), then the model for one with several; search, favorites (synced), locked once a chat starts           | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Reasoning effort, Fast                                                                                                                                                                               | ✓ (Hermes)                                                                                                                                                                                                                                                                                                                                                 |
| Runtime mode (Supervised, Auto-accept edits, Full access)                                                                                                                                            | — (it governs Otter's own tools, which need the mail)                                                                                                                                                                                                                                                                                                      |
| Drafts kept per chat                                                                                                                                                                                 | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Find in chat                                                                                                                                                                                         | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Chat details: agent, where it ran, session ID, outputs and sources                                                                                                                                   | ✓ (pages and OpenClaw's files open in the app; mail opens the chat in Otter on the web)                                                                                                                                                                                                                                                                    |
| A file the agent linked: text with line numbers, Markdown as it reads, anything else in Quick Look; copy, share                                                                                      | ✓ OpenClaw (its gateway serves the agent's workspace)                                                                                                                                                                                                                                                                                                      |
| Tabs beside the chat: conversations, drafts, files                                                                                                                                                   | —                                                                                                                                                                                                                                                                                                                                                          |
| The mail on screen as context; "Chat about this"                                                                                                                                                     | Send to agent in Otter Mail opens a new chat with the mail attached (pointers, not mail)                                                                                                                                                                                                                                                                   |
| Fork a conversation                                                                                                                                                                                  | —                                                                                                                                                                                                                                                                                                                                                          |
| OpenClaw's live browser: watch the agent's tab, its pointer, take control                                                                                                                            | ✓ (a globe above the composer; taps, scrolling, typing, address, pop-ups, file picker; one tab, pinch to zoom and pan)                                                                                                                                                                                                                                     |
| Claude and Codex                                                                                                                                                                                     | their chats, read                                                                                                                                                                                                                                                                                                                                          |
| Notifications when an agent asks, delivers or finishes                                                                                                                                               | ✓ push, app closed too (respects the synced Agent notifications setting, chosen here too (Settings, Notify about), passive for finished replies, collapsed per chat): quiet while active at your computer (unresolved asks escalate after 60 seconds) unless you wrote from your phone; cleared on open/resolve anywhere. A finished answer: OpenClaw only |
| Scheduled: list by Active, Paused, Kept by the agent; filters; what isn't working                                                                                                                    | ✓                                                                                                                                                                                                                                                                                                                                                          |
| A task: run now, pause, edit, delete, history with each run's transcript, results in Otter                                                                                                           | ✓                                                                                                                                                                                                                                                                                                                                                          |
| New and edited tasks: agent, what, when (daily to cron, time zone), where results go                                                                                                                 | ✓ (recipients typed, not suggested)                                                                                                                                                                                                                                                                                                                        |
| Drive: My Drive, shared drives, Shared with me; filters (type, this week, archived), sort, search; folders                                                                                           | ✓ (a tab; your Otter account's, no sign-in of its own)                                                                                                                                                                                                                                                                                                     |
| A document: Markdown, text, CSV/TSV and workbooks drawn; images; pages, PDFs and videos in the app; versions, make one current                                                                       | ✓                                                                                                                                                                                                                                                                                                                                                          |
| A document's actions: share, ask an agent, copy link, save or share, rename, new version, move, archive, restore, delete permanently                                                                 | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Drive's folders: new, share or manage members, rename, move, delete; upload files or photos                                                                                                          | ✓                                                                                                                                                                                                                                                                                                                                                          |
| Drive's Share: people, roles, notify, link access, leave; drives on or off                                                                                                                           | ✓ (drive settings, API keys and editing are on Mac and web)                                                                                                                                                                                                                                                                                                |
| Settings: your agents (none at first; Add agent, as many of a kind as you like, each with its name, picture and connection; Remove), new chats start with, follow-up behavior, System / Light / Dark | ✓ (Hermes, OpenClaw, varys)                                                                                                                                                                                                                                                                                                                                |
| Demo                                                                                                                                                                                                 | TestFlight / Xcode builds only                                                                                                                                                                                                                                                                                                                             |

## Browser

Browser is both a full desktop module in the left rail (with pinned tabs, bookmarks, open tabs,
agent pages and a start screen) and a split view in the main window (⌘⇧B).
Links in mail and the agent panel open beside the current view. When space is tight,
Otter puts the page and the current view in separate tabs. Opening a panel or resizing the window
keeps the last side you used in front. At the smallest widths, an Open pages menu replaces the tab strip.
Close the last page tab to return to the original view. When there's room for a split, double-click a
page tab or use its context menu to toggle full view. The ↗ button opens the same tabs in the Browser
module. Linked pages show the site address and Back and Forward when available. The page menu has
Reload and Open in Default Browser. Choose where links open in Settings › Browser.
Calendar and Agent remember their own right panel widths. In Agents, a chat’s pages open beside it.
The pages live in a session of their own, apart from the app's. A web page can't embed other sites, so the web app opens links
in a new browser tab as before.

| Feature                                                                                                                                                                                                                                                                                                                                | Mac | Web | iPhone |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | --- | ------ |
| Browser module in the left rail: pinned tabs (with drift dot and reset to pinned URL), drag reorder, open tabs sidebar, agent pages, start screen                                                                                                                                                                                      | ✓   | —   | —      |
| Split view beside Mail (⌘⇧B) with handoff to the Browser module                                                                                                                                                                                                                                                                        | ✓   | —   | —      |
| Pages as tabs: back, forward, reload, address and search                                                                                                                                                                                                                                                                               | ✓   | —   | —      |
| ⌘F finds in the page                                                                                                                                                                                                                                                                                                                   | ✓   | —   | —      |
| Page menu: find, print, zoom, screenshot (to the clipboard), history, import, clear data, settings                                                                                                                                                                                                                                     | ✓   | —   | —      |
| Downloads straight to Downloads, listed in the toolbar (open, show, cancel); History, searchable; the address bar suggests from it                                                                                                                                                                                                     | ✓   | —   | —      |
| Full view (⇧⌘F): the browser has the window, Mail a tab before its pages                                                                                                                                                                                                                                                               | ✓   | —   | —      |
| ⌘W closes a page, returning to the last tab viewed; the last closes it                                                                                                                                                                                                                                                                 | ✓   | —   | —      |
| Drag to reorder tabs; ⌃Tab (⇧ back) shows every tab, most recently used first, and switches on release                                                                                                                                                                                                                                 | ✓   | —   | —      |
| Links in mail and chat open in a tab or the default browser; ⌘-click flips                                                                                                                                                                                                                                                             | ✓   | —   | —      |
| Start page (⌘T): new chat, extensions, suggested sites; ⌘L for the address                                                                                                                                                                                                                                                             | ✓   | —   | —      |
| Sign-in popups, links to other apps (asked first), mailto: opens a message                                                                                                                                                                                                                                                             | ✓   | —   | —      |
| Context menu, site info (clear a site's data), clear all browsing data                                                                                                                                                                                                                                                                 | ✓   | —   | —      |
| Sites ask for camera, microphone, location, notifications, clipboard; screen sharing                                                                                                                                                                                                                                                   | ✓   | —   | —      |
| Chrome Web Store extensions: add (asked first), auto-update                                                                                                                                                                                                                                                                            | ✓   | —   | —      |
| Toolbar: pinned extensions, Extensions menu, badges, popups                                                                                                                                                                                                                                                                            | ✓   | —   | —      |
| Settings › Browser: extensions on/off, details, remove, developer mode                                                                                                                                                                                                                                                                 | ✓   | —   | —      |
| Extensions' context menu items and notifications                                                                                                                                                                                                                                                                                       | ✓   | —   | —      |
| Native messaging (an extension talking to its Mac app, e.g. 1Password's)                                                                                                                                                                                                                                                               | ✓   | —   | —      |
| Import from Chrome, Arc, Brave, Edge, Vivaldi or Chromium: sign-ins, extensions                                                                                                                                                                                                                                                        | ✓   | —   | —      |
| Agents use the browser: tabs, read (every frame, extensions' too), click, type, keys, scroll, screenshot                                                                                                                                                                                                                               | ✓   | —   | —      |
| Tabs have an owner: an agent's pages are its chat's (beside the conversation, and a group named for the chat after yours while its panel is open, which folds, opens the chat, and lights the tab the agent is working in); it can take one of yours into the chat, and you can give a tab to the chat or move its pages back to yours | ✓   | —   | —      |
| Agents sign in with 1Password's menu, never seeing a password; Solve CAPTCHAs (on by default)                                                                                                                                                                                                                                          | ✓   | —   | —      |
| Take control of a page from an agent (toolbar, or Move to your tabs): its debugger and focus emulation are released, agents stay out until let back in                                                                                                                                                                                 | ✓   | —   | —      |
| Windows pages open: sign-in popups, blank windows their opener fills, same-origin blob windows (opener kept, sandboxed)                                                                                                                                                                                                                | ✓   | —   | —      |
| Browser Diagnostics (⋯ menu): failed requests and frames, popups, crashes, challenge outcomes, agent control; previewed, copied or saved; site names only if asked; agents read a tab's with browser_diagnostics                                                                                                                       | ✓   | —   | —      |

The Browser sidebar puts pinned tabs in a draggable grid above bookmarks and folders.
Open a new tab from the sidebar or with ⌘T (Ctrl+T on Linux). The Calendar companion
stays out of Browser and remembers its state when you return to Mail.
Drag a tab to the grid to pin it, or back to the tabs list to unpin it. Drop a tab on Bookmarks
or a folder to save its link and leave the tab open. You can also save a page from its toolbar
or add an address from the sidebar or new tab screen. Bookmarks
stay on this device when tabs close. Removing a folder keeps its links in Bookmarks. New tabs
offer search with history suggestions, pinned shortcuts, History and Browser settings.
The blank option in Labs keeps just the search field.

Extensions install through electron-chrome-web-store (MIT) and run on Electron's extension
support, plus Otter's own layer for what Chrome has and Electron doesn't
(`extensions/browser/desktop/extensions.ts` and its preload): `chrome.action`, the rest of
`chrome.tabs`, `chrome.windows`, `contextMenus`, `notifications`, `webNavigation`, `commands`,
`permissions`, native messaging, `debugger` (on the tab's DevTools protocol), `tabGroups`
(kept, not drawn), `downloads` on the browser's own, and simple `privacy`. To connect 1Password to
its desktop app on Mac, add Otter in 1Password's Settings › Browser › Add Browser. It then
shares the desktop app's unlock, including Touch ID. A site asks before it uses the camera, microphone, location, notifications or
the clipboard, Chrome's way (Allow while visiting, Allow this time, Never allow); clearing a
site's data forgets its answers. Screen sharing uses macOS's own picker.

Agents drive the browser as Aside's does (`extensions/browser/desktop/agent.ts`, core's
`tools/browser.ts`): Chrome's DevTools protocol on the tab, each frame read in its own session
(1Password's menu in the page is a frame of its extension), and clicks and keys sent as the
user's own input, which 1Password requires. A read cuts long text and gives it a ref: with that
ref, or `text` for the whole page, `browser_snapshot` returns it in full, line breaks kept, in
parts of 20,000 characters. There's no tool to run scripts: these are the user's signed-in pages.
A page nobody sees is still drawn, behind the app, while an agent works in it, so it can be
pictured; every command ends in a minute or less, with an error if the page doesn't answer.
Password fields read as `••••`; the agent picks a
login in 1Password's menu and 1Password fills it. Settings › Browser › Solve CAPTCHAs (synced)
says whether the agent solves a CAPTCHA it meets or asks the user to.
Each page is the user's or a chat's (`chatId` on the browser's tab; core's `turn-chats.ts` says
which chat a turn is for): pages an agent opens are its chat's and keep running off screen, and
`browser_take` moves one of the user's tabs, live, into the chat. A chat sees the user's tabs and
its own, never another chat's. The Browser sidebar groups agent pages by chat. The Agent pages
section sits above regular tabs and starts collapsed, as do the chats inside it. Settling a chat manually or after the configured quiet period
closes its local pages once the chat is no longer being viewed or running. A page visible in Browser
stays open until you switch away. Reopening the chat
can restore them from its saved tabs. Pages taken back by the user stay open.

Settings › Browser › Import brings a Chromium browser's sign-ins (its cookies, decrypted with
the key the browser keeps in the macOS keychain, or the Linux keyring) and the extensions you
added from the Chrome Web Store (`extensions/browser/desktop/browser-import.ts`). Linux offers
Chrome, Brave and Chromium.

## Translation

| Feature                                        | Mac                  | Web                               | iPhone               |
| ---------------------------------------------- | -------------------- | --------------------------------- | -------------------- |
| Translate a message; auto for unread languages | ✓ (Apple, on-device) | Chrome only (built-in Translator) | ✓ (Apple, on-device) |

## Mac-only

- Dock badge (off by default; Settings → General); launch at login; default mail app (mailto: links).
- Drag attachments out to Finder.
- Menus: Sync Now, Back / Forward (⌘[ ⌘]).
- Auto-update from GitHub Releases ("Restart to update"), or all at once from ⌘K ("Update Otter
  Mail": check, download, restart). The web app follows its channel's latest release: open tabs
  offer "Reload to update"; the iPhone app updates through TestFlight. The update capsule in
  the sidebar's footer shows the download's progress, and hovering it lists the pull requests
  merged since your version (GitHub's compare of the two tags, without the iPhone's, docs and
  CI).

## Otter account & devices

| Feature                              | Mac      | Web      | iPhone   |
| ------------------------------------ | -------- | -------- | -------- |
| Otter account                        | optional | required | optional |
| Sign out; devices, sign out a device | ✓        | ✓        | ✓        |
| Delete account                       | ✓        | ✓        | ✓        |

The Google-backed Otter identity also signs in to Otter Drive. Drive receives only identity
claims; Gmail authorization stays with Mail. Existing Mail accounts and sessions keep their IDs.
Sign-in and account management live at `accounts.otterware.app` (`apps/otter-accounts-server`), a dedicated
service with its own identity database. Mail's old endpoints remain compatible with installed clients.
The web apps automatically reuse an existing Accounts login in the same browser. **Sign out
of Otter** in either web app signs out of both Mail and Drive in that browser, including
older sessions. Other browsers, the Mac and iPhone apps, and CLI credentials stay signed in.
Accounts used by Drive are deleted through the central account page, which confirms
the effect on both apps and requires transferring or deleting owned shared drives first. Older Mail
clients receive a link to that page instead of deleting a shared identity without confirmation.

## Google OAuth scopes

What each scope in `GMAIL_SCOPES` (`packages/contracts/src/google.ts`) is for:

- `https://mail.google.com/`: every Gmail mail feature (reading, search, sending, drafts,
  labels, delete forever, push). The iPhone app asks for this one and `gmail.settings.basic`
  only (plus `openid email profile`).
- `gmail.settings.basic`: saving signatures in Gmail (reading them needs only the mail scope).
- `calendar.events`: events on every calendar the user can edit, shared ones included:
  creating, editing, deleting and answering invitations in place, and their changes (push).
- `calendar.calendarlist.readonly`: every calendar on the account's list (shared, followed:
  birthdays, holidays), with its color and default reminders.
- `calendar.freebusy`: teammates' busy times (⌘P, and saved teams).
- Sign-ins from before these (`calendar.readonly`, `calendar.events.owned`) keep what they
  could do. One that can't read the calendar list sees the primary calendar only; the calendar
  and Settings › Accounts › Services say so, with Allow calendar access (signs in again).
- Outlook needs nothing new for its own calendars (`Calendars.ReadWrite`); calendars shared
  with an Outlook mailbox are listed but can't be read without `Calendars.Read.Shared`, which
  isn't asked for (a refresh asking for an ungranted scope fails).
- `contacts.readonly` + `contacts.other.readonly`: contact photos for sender avatars.
- `gmail.metadata` (the relay, not `GMAIL_SCOPES`): opt-in background notifications, a
  separate grant (`apps/otter-server/src/notification-connections.ts`).

## Gaps worth closing

- iPhone: calendar invitations (card and RSVP).
- iPhone: rich text in the composer.
- iPhone: forward with the original HTML.
- iPhone: synced draft autosave and undo send.
- iPhone: Gmail contact photos for senders (it doesn't ask for the contacts scope).
- iPhone: create, rename and delete labels; Empty Trash / Junk.
- iPhone: automatic translation of HTML mail (plain text only).
- iPhone: phone numbers and addresses in HTML mail (only its `tel:` links).
- iPhone: unread counts in the mailbox picker, a list row's menu, New message from a held tab,
  conversations zooming from their rows.
- Web: translation outside Chrome.
- Web: offline bodies (the Mac downloads them).
- iPhone: snooze and send later.
- All: remote-image blocking, print, show original.
