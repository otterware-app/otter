# Google OAuth verification

Otter applications use the `otterware` Google Cloud project (number `997327858649`, owned by
the maintainer's Google account). Laurin has Editor access. The consent screen is published for external
users. Branding and data access are verified separately, and neither depends on a deploy. Until
data access is verified, signing in to Gmail or Calendar shows the unverified-app warning and
Google's 100-user cap applies. Private reviewer credentials and login instructions go to Google
separately. Never commit them or show them in the public video.

## Status

- **Branding:** verified 5 November 2026 through the project owner's Search Console properties.
- **Data access:** "In review" since about 2 November 2026. Google hasn't emailed since 7 October.
- **7 October email** (on the thread for the old `otter-mail` project, `187875144740`): Gmail
  functionality verified. Calendar and Contacts weren't demonstrated, so Google asked us to
  demonstrate them or remove them. Two earlier rejections cited a "scope discrepancy": the
  scopes the code requests must exactly match the scopes saved in Data access.
- **Users:** 51 of the 100-user cap.
- **CASA** (the security assessment the restricted Gmail scopes need): not started.

## Scopes

The code requests exactly these scopes, and Data access must list the same set:

| Scope                            | Asked by                                                    |
| -------------------------------- | ----------------------------------------------------------- |
| `openid`, `email`, `profile`     | every client                                                |
| `https://mail.google.com/`       | Mac, Linux, web, iPhone (`GMAIL_SCOPES`)                    |
| `gmail.settings.basic`           | Mac, Linux, web, iPhone                                     |
| `contacts.readonly`              | Mac, Linux, web                                             |
| `contacts.other.readonly`        | Mac, Linux, web                                             |
| `calendar.events`                | Mac, Linux, web                                             |
| `calendar.calendarlist.readonly` | Mac, Linux, web                                             |
| `calendar.freebusy`              | Mac, Linux, web                                             |
| `gmail.metadata`                 | the relay, for iPhone background notifications (Web client) |

`GMAIL_SCOPES` and `gmailScopes()` are in `packages/contracts/src/google.ts`. A sign-in asks only
for the services the user chose (Mail, Calendar). The iPhone app asks for the identity scopes,
`https://mail.google.com/` and `gmail.settings.basic` only (`packages/mobile/ios/MailAuth.swift`).
The `gmail.metadata` grant is separate, opt-in, and made by the relay
(`apps/otter-server/src/notification-connections.ts`) with the Web client, unless
`NOTIFICATION_GOOGLE_CLIENT_ID` names a client of its own.

Each scope is the narrowest one that supports its feature. Google's reference confirms what each
call accepts: `events.list/get/insert/patch/delete/watch` accept `calendar.events`,
`calendarList.list/get` accept `calendar.calendarlist.readonly`, and `freeBusy.query` accepts
`calendar.freebusy`.

Sign-ins made before these scopes keep working with what they were granted: `calendar.readonly`
and `calendar.events.owned` cover the same reads and owned-calendar writes. A sign-in that can't
list calendars shows only the primary calendar and offers Allow calendar access, which signs in
again. Without contacts access, avatars fall back to Gravatar. Without `gmail.settings.basic`, a
signature is kept in Otter until the account signs in again.

## Submitting

Use Google Auth Platform → Data access (https://console.cloud.google.com/auth/scopes?project=otterware).
The form saves only once every field is filled, including the video link.

Product description for every field that asks for one:

> Otter is your daily work in one app: mail, calendar, files and tasks, with the user's own
> optional agents working across them. It runs on Mac and Linux, and on the web at
> https://otter.otterware.app (https://otterware.app/mail/).

### calendar.events

> Otter has a full calendar beside the user's mail. With calendar.events, the user sees their
> events and creates, edits and deletes them on any calendar they can edit, including calendars a
> teammate shared with them with edit rights. When an invitation arrives by email, the user can
> Accept, Decline or answer Maybe from the message or the event, and Otter records the answer on
> that event (events.patch of the user's attendee response). Otter keeps the calendar current
> with events.watch. calendar.events.owned isn't enough, because it only reaches calendars the
> user owns, and editing a shared calendar is a core feature. The read-only scopes can't create,
> edit or answer anything. If the user asks one of their optional agents, its calendar tools do
> the same things. Their write tools request approval in the default supervised mode.

### calendar.calendarlist.readonly

> Otter's calendar shows every calendar on the user's Google Calendar list: their own, those
> shared with them and those they follow (birthdays, holidays), each with its name, color and
> default reminders (calendarList.list and calendarList.get). It's read-only. Otter never changes
> the user's calendar list.

### calendar.freebusy

> To find a time to meet, the user looks up teammates (⌘P, or a team they saved), and Otter shows
> when each one is busy beside the user's own calendar, through freeBusy.query. Otter sees only
> busy times, never the teammates' events, and only what Google already shares with the user.

### contacts.readonly, contacts.other.readonly

> Otter shows the names and profile photos of the people the user corresponds with next to their
> messages, and suggests recipients while the user types an address. Both scopes are read-only.
> Otter never modifies contacts.

### gmail.settings.basic

> Otter lets the user edit the email signature of each Gmail account in its settings. The
> signature is saved in Gmail itself (users.settings.sendAs.patch on the account's own address),
> so it's the same in Gmail on the web and in Otter on every device, and Otter adds it to the
> messages the user writes. Reading the signature needs only the Gmail scope. Saving it needs
> gmail.settings.basic. Otter changes no other Gmail setting.

### https://mail.google.com/

Features: **Email client**.

> Otter is a full Gmail client that users sign in to in place of the Gmail website. With this
> scope, the user reads and searches their mail, sends, replies and forwards, saves drafts,
> applies and removes labels, archives, marks mail read or unread, moves mail to Trash or Spam,
> and permanently deletes messages when they empty Trash or Spam or choose Delete Forever.
> Narrower scopes aren't enough. gmail.modify can't permanently delete messages:
> users.messages.delete and batchDelete need https://mail.google.com/. gmail.readonly, send and
> compose each cover only part of what an email client does. Mail is fetched directly from the
> Gmail API to the user's computer or browser and cached there, for speed and offline reading. A
> browser can't hold a lasting Google sign-in, so in the web app (https://otter.otterware.app)
> our relay performs the OAuth code exchange and token refreshes. Tokens pass through the relay
> but aren't stored: the refresh token is encrypted by the relay and kept only in the user's
> browser. Gmail push notifications (users.watch, through Google Cloud Pub/Sub) reach our relay.
> They carry only the mailbox address and a history ID, which the relay forwards to the user's
> devices so they sync at once. Users can also ask their optional agents to work with mail and
> calendar through tools. Agents use the user's own model provider. Chats and tool results,
> including mail content, sync through the user's Otter account until the chat or account is
> deleted. Write tools request approval in the default supervised mode. We don't sell data, use
> it for ads or train AI models on it. Our use and transfer of Google data follows the Google API
> Services User Data Policy, including the Limited Use requirements.

### gmail.metadata

> Background notifications on iPhone are opt-in. When the user turns them on for a Gmail mailbox,
> they grant our server gmail.metadata, separately from the app's own sign-in. Our server then
> watches the mailbox (users.watch through Pub/Sub) and checks that a new message is unread in
> the inbox (history and message IDs and labels only) before it sends a push notification with
> generic text. The iPhone itself then fetches the message from Gmail to show it. The server
> never reads message bodies or headers. It keeps the grant encrypted, and deletes it when the
> user turns notifications off.

### Demo video (unlisted YouTube, English, 3–5 minutes)

Record the released app with a reviewer test account, narrating or captioning each step. Show
every OAuth client that has these scopes: record the Web client in the browser and the Mac
client in the desktop app, or present them as two clearly titled parts.

1. Open https://otter.otterware.app, sign in, and add a Gmail account with Mail and Calendar
   selected.
2. Google's consent screen, with the address bar expanded so that the `client_id` is readable
   (`997327858649-hvcu3vfk5m83q9jid8g17pv6etmc491v…` on the web,
   `997327858649-n30jr99d21200libki4bgeojpr1kfq59…` on the Mac). Show every scope in the list,
   then Continue.
3. Gmail: the inbox loads. Open and read a message, search, reply and send, add a label,
   archive, then move a message to Trash and empty Trash (a permanent delete).
4. Contacts: a sender's photo next to their message, then recipient suggestions while composing.
5. Settings: change the signature and show the same signature in Gmail on the web.
6. Calendar, `calendar.calendarlist.readonly`: open Calendar and show the calendar list, with
   the user's own calendar, a calendar a teammate shared and a followed one (Holidays). Toggle
   them, and show their colors matching Google Calendar.
7. Calendar, `calendar.events`: create an event on the primary calendar, then create, edit and
   delete one on the shared calendar the account can edit. Show each change in Google Calendar.
   Open an invitation email and Accept it, then show the answer in Google Calendar.
8. Calendar, `calendar.freebusy`: look up the teammate (⌘P) and show their busy times beside the
   user's calendar.
9. Agent: show the data-sharing notice and a supervised approval, ask the agent to summarize a
   demo message and to create an event, and show the event in Google Calendar.
10. Notifications, `gmail.metadata`: on iPhone, turn on background notifications for the
    mailbox, show the separate Google consent (Web client, `gmail.metadata` only), send the
    mailbox an email, and show the notification arrive.

Use only synthetic content in the reviewer account. A teammate account that shares a calendar
with it is needed for steps 6–8.

### After submitting

Google reviews the submission, which usually takes a few weeks, and answers by email to
the project owner. For the restricted Gmail scopes, it then requires a CASA security
assessment from an authorized lab, renewed yearly. Follow the instructions in that email.

## Next steps

1. In Data access, save exactly the scope set above: add `calendar.events`,
   `calendar.calendarlist.readonly` and `calendar.freebusy`, and remove `calendar.events.owned`,
   `calendar.readonly` and any scope that's not listed.
2. Delete the dead `cloud.otterware.app` redirect URI from the clients that still list it.
3. Record the demo video above and save its link in Data access.
4. Reply on the 7 October thread: Calendar and Contacts are now demonstrated, the scope list
   matches the code exactly, and the video's link.
5. Start CASA once Google asks for it.

## Clients

These are the OAuth clients in `otterware` (Google Auth Platform → Clients). All of them request
the identity scopes as well. Secrets live in Cloudflare or GitHub settings, never in this
repository.

| Client | Client ID (`997327858649-…`) | Used by |
| ------------------------------- | ---------------------------------- |
| Web | `hvcu3vfk5m83q9jid8g17pv6etmc491v` | The web app's Gmail through the relay (`GOOGLE_GMAIL_CLIENT_ID`), Google sign-in to Otter accounts (`GOOGLE_AUTH_CLIENT_ID`), and `gmail.metadata` notifications |
| Mac | `n30jr99d21200libki4bgeojpr1kfq59` | The desktop app (Mac and Linux) release builds |
| iPhone Development | `0dfa4knnv1ur7021dn1ojuovoj1i3ed8` | Otter Mail for iPhone, `dev.otterware.mail.dev` |
| iPhone App Store | `vcvktkdnrs6p8c31ucsp1oeia7l8taho` | Otter Mail for iPhone, `dev.otterware.mail` |
| Otter Calendar - Desktop | `lp9asje3r9shdf2iia4ce0vgbm0613n5` | Otter Code and its Calendar (`GOOGLE_CALENDAR_CLIENT_ID` in accounts). Being retired with Otter Code |
| Otter Calendar | `41mr71tt0kku71ktovkbeo58k5vdeeme` | Trusted by accounts as `GOOGLE_OTTERWARE_CLIENT_ID` |
| Otter Mail dev (demo mailboxes) | `nhnvtc2q…` | Development only: `pnpm dev:demo --login` and the demo mailboxes |

## The web app

The web app uses the Web client, which the relay uses for both Otter sign-in and Gmail sign-in.
Its Gmail tokens pass through the relay, so Google treats the restricted Gmail scopes as reached
through a server. Expect the CASA security assessment to be required, whatever the Mac app alone
would need.
