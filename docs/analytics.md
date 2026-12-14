# Usage analytics

Anonymous counts of how Otter is used: daily, weekly and monthly actives, retention, how often
features are used and how far people get through setup. Sentry ([error-reports.md](error-reports.md))
says what broke and for whom; this says what's used, by no one in particular. It goes to
PostHog Cloud EU (https://eu.posthog.com/project/378986), only from a device whose user said yes.

## Consent

- Opt-in, per Otter account: core's settings keep `usageAnalytics` (`null` until asked, then
  `true` or `false`), synced as the account's `settings:usageAnalytics` preference (core's
  `preferences.ts`), so one answer covers every device and app signed in to it. A device sends it
  only when its own answer changes, so a stale copy never overwrites a newer one, and a device
  never asked sends nothing, so it never clears the account's. Signed out (a desktop app without an account), it
  stays on the device until that device signs in.
- Nothing is sent, and no install id exists, until the user says yes. A no, or turning it off,
  deletes the id; a later yes makes a new one. The id is per device and never goes through the
  account: one person on three devices counts as three installs, which is what keeps it
  anonymous to Otterware too.
- New users on the Mac, Linux and the web are asked during setup, right after Welcome ("Help
  improve Otter", two equal buttons). Whoever set up Otter before that, or skipped the step,
  sees a card in the sidebar until they answer. The iPhone apps' welcome screens are sign-in
  screens, so there the same card sits at the top of the mailbox list (Otter Mail) or the chats
  list (Otter Agents) until the account has an answer.
- Settings → General → Support → **Share anonymous usage**, beside Send error reports and
  separate from it. Otter Mail for iPhone: Settings → Support; Otter Agents: Settings → Privacy.
- Events from before the app knows the choice (its first moments) are held in memory, then
  sent or dropped.

## What's sent

Every event carries `app` (`otter`, `mail`, `agents`), `platform` (`mac`, `linux`, `web`,
`ios`), `version` and `channel` (`stable`, `nightly`; the iPhone apps are always `stable`),
and the install id as its distinct id:
a random UUID made on the device at the first yes, never linked to the Otter account.

| Event                                             | When                                                                          | Properties                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `app_opened`                                      | the day's first launch or return to the app (once a day)                      | mailboxes by provider in buckets (`gmail`, `outlook`, `imap`: `0`, `1`, `2-3`, `4+`), `custom_mailboxes` (bucket), `otter_account`, `agent_kinds`, `mail_layout`, `sidebar_mode` (`one`, `all`), `plugins` (enabled)                                                                                                                       |
| `settings_snapshot`                               | with the day's `app_opened`                                                   | each counted setting (`TRACKED_SETTINGS`) by its id: core's settings (notifications, sync, launch at login…) with their value, defaults included; the synced preferences with theirs, or `default` where never set                                                                                                                         |
| `day_summary`                                     | the first launch or minute of a new day, for the last day the app was used    | ranges (`0`, `1-4`, `5-19`, `20-49`, `50-99`, `100+`) of `conversations_opened`, `archived`, `trashed`, `starred`, `labelled`, `agent_chats_opened`; `active_minutes` in front (`0-4`, `5-29`, `30-119`, `120-299`, `300+`); `spaces` used (`mail`, `calendar`, `agents`, `browser`, `settings`, a plugin's workspace; Mac, Linux and web) |
| `usage_enabled`                                   | a yes                                                                         | `from` (`setup`, `prompt`: the card, `settings`)                                                                                                                                                                                                                                                                                           |
| `first_launch`                                    | a yes during setup on the install's first run                                 |                                                                                                                                                                                                                                                                                                                                            |
| `setup_step`                                      | each setup step reached, once (the steps after the question)                  | `step` (`mailbox`, `look`, `habits`, `agent`, `keys`, `done`)                                                                                                                                                                                                                                                                              |
| `mailbox_added`                                   | the first mailbox of each provider                                            | `provider`                                                                                                                                                                                                                                                                                                                                 |
| `mailbox_connect_failed`                          | adding a mailbox cancelled or failed                                          | `provider`, `reason` (`cancelled`, `auth`, `network`, `duplicate`, `invalid`, `other`: sorted from the error, never its text)                                                                                                                                                                                                              |
| `mailbox_removed`, `agent_removed`                | a mailbox or an agent removed                                                 | `provider`; `agent_kind`                                                                                                                                                                                                                                                                                                                   |
| `first_sync_done`                                 | a mailbox's first full sync, seen finishing                                   |                                                                                                                                                                                                                                                                                                                                            |
| `first_conversation_opened`                       | the first conversation opened                                                 |                                                                                                                                                                                                                                                                                                                                            |
| `agent_added`                                     | the first agent of each kind                                                  | `agent_kind`                                                                                                                                                                                                                                                                                                                               |
| `setup_finished`                                  | setup's last step                                                             |                                                                                                                                                                                                                                                                                                                                            |
| `search`                                          | a search run (typed or from a sender, not each keystroke)                     |                                                                                                                                                                                                                                                                                                                                            |
| `compose_opened`, `reply_opened`                  | a new message; a reply, reply all or forward                                  | `reply_opened`: `kind` (`reply`, `reply_all`, `forward`)                                                                                                                                                                                                                                                                                   |
| `message_sent`, `send_scheduled`                  | a message sent (after Undo's wait) or scheduled                               |                                                                                                                                                                                                                                                                                                                                            |
| `undo`, `snooze`                                  | an undo (⌘Z or the toast, Undo send too); a snooze                            |                                                                                                                                                                                                                                                                                                                                            |
| `command_palette_opened`, `command_run`           | ⌘K; a command run from it                                                     | `command`: its id, or the kind before `:` for a mailbox, chat or message                                                                                                                                                                                                                                                                   |
| `browser_opened`, `calendar_opened`               | the browser split shown; the calendar (space or panel)                        |                                                                                                                                                                                                                                                                                                                                            |
| `event_created`                                   | a calendar event made                                                         |                                                                                                                                                                                                                                                                                                                                            |
| `agent_turn_started`                              | a message sent to an agent                                                    | `agent_kind`                                                                                                                                                                                                                                                                                                                               |
| `approval_answered`, `question_answered`          | an agent's request for approval answered; its question answered (not skipped) | `decision` (`once`, `session`, `always`, `deny`)                                                                                                                                                                                                                                                                                           |
| `call_started`                                    | a call with an agent                                                          |                                                                                                                                                                                                                                                                                                                                            |
| `plugin_used`                                     | a plugin's main action                                                        | `plugin`, `action`: `translation` `translate`; `sign-in-codes` `copy`, `copy_trash`; `calendar-invites` `accepted`, `declined`, `tentative`; `todoist` `task_created`                                                                                                                                                                      |
| `scheduled_task_created`, `alias_mailbox_created` | a new scheduled task; an alias given its own mailbox                          |                                                                                                                                                                                                                                                                                                                                            |
| `custom_mailbox_created`                          | a custom mailbox made (Settings → Mail)                                       |                                                                                                                                                                                                                                                                                                                                            |
| `setting_changed`                                 | a switch or choice changed (`TRACKED_SETTINGS`)                               | `setting` (its id), `value` (the choice, or true/false)                                                                                                                                                                                                                                                                                    |

The setup events are sent once per install (and per provider or kind), so a funnel starts at
`first_launch`: installs that agreed later, from the card or Settings, aren't in it. A funnel
`first_launch` → `setup_step` (`mailbox`) → `mailbox_added` → `setup_step` (`look`) … →
`setup_finished` shows the step people stop at, and `mailbox_connect_failed` why adding a
mailbox didn't finish.

The day's tally (`day_summary`) is kept on the device (`otter:usage-day`, beside the install
id) and sent in ranges when the next day begins, so how much Otter is used costs one event a
day rather than one per archive. A minute counts as active when the app is in front at its
end. A no deletes the tally with the id.

## What's never sent

No mail or anything from it: no addresses, names, subjects, bodies, sender domains, label or
folder names, how many messages a mailbox holds, contacts, calendar events, chat text, file
names or URLs. Nothing tied to the Otter account (its id, email) and nothing PostHog would add on its own: no page
URLs or titles, referrers, screen sizes, device names, session ids, IP-based location (GeoIP is
off on every event), person profiles (`identify()` is never called), autocapture, page views,
session replay, heatmaps, surveys, exceptions or feature flags.

This follows Google's Limited Use rules and what Otter told Google
([google-verification.md](google-verification.md)): no mail content, no ads, nothing sold.

## How it's built

- `@otter/client`'s `usage.ts` is the only way in: `track(event, properties)`, with the typed
  list of events and the properties each may carry. `track()` keeps only the event's own
  properties, and only plain values: a boolean, or a word of at most 48 letters, digits and
  `_ . : + -` (no spaces, `@` or `/`, so no address, name, path or URL fits). The setup events
  and the heartbeat are deduplicated there, in the host's storage (`otter:usage`, with the
  install id). It also rebuilds every event the SDK is about to send (`anonymousEvent`, the
  SDK's `before_send`) from that list, and drops the SDK's own events.
- Each app gives the client a transport on its host (`Host.usage`): PostHog in a release build
  with a key (`apps/otter-web/src/main/usage.ts`, `packages/mobile/src/usage.ts`), loaded at the
  first event after a yes; the console in development (`[usage] search {…}`), which never
  sends; nothing in a build without a key (forks, tests) or over made-up data, which then
  offers no choice. On the iPhone, `@posthog/core` sends its own `distinct_id` outside the
  properties, so the transport makes one client per install id (`bootstrap`); and it fetches
  its remote config at startup whatever its options say, so the transport's `fetch` lets only
  the event batch through.
- Many of the events are counted in `@otter/client`'s calls (`mailApi`, `agentApi`, the chat
  store, synced preferences), so every app gets them; the rest are in the screens.

### Adding an event

1. Add it to `UsageEvents` and `ALLOWED` in `packages/client/src/usage.ts` (and `ONCE` if it's
   once a day or once per install), with only coarse properties: a kind, a choice, a bucket
   (`bucket(count)`), never a name or a number.
2. Call `track("…")` where the user does the thing, once per action: never per keystroke,
   scroll, render or poll.
3. Add it to the table above, and check the volume below still fits.

## Volume and the free tier

PostHog's free tier is 1,000,000 Product analytics events a month (checked on posthog.com on
2026-12-02). Events without a person profile are billed only at that rate; identified events
cost an extra add-on, which `person_profiles: "never"` avoids.

A user who opens Otter every working day sends about: 22 heartbeats, each with a settings
snapshot and the last day's summary (66 events), a dozen setup events once,
and some 25 feature events a day (a few composes, sends, replies and searches, ⌘K, a calendar
look, a handful of agent turns), so roughly **550–750 events a month**; a light user far fewer.
The free tier then covers about 1,400 daily users. A launch of the app never sends more than
300 events a day (a guard against a bug sending in a loop). If the volume nears the limit,
count the feature events in `day_summary` instead of one by one. PostHog's billing page shows the
month's count; set a billing limit of $0 there.

## Setup

- A PostHog Cloud EU project (Otterware's "Default project", 378986), set so (2026-12-02):
  - **Autocapture**: web autocapture, heatmaps, web vitals, dead clicks and exception
    autocapture off (mobile autocapture is the SDK's choice, off in our code).
  - **Session replay**: off, with its console and network capture. **Surveys**: off.
  - **Privacy**: "Discard client IP data" on.
  - Person profiles are the SDKs' setting (`person_profiles: "never"`), not the project's.
  - Billing: the free plan; a billing limit keeps anything from ever being charged.
- The project API key (`phc_…`, public, like Sentry's DSNs) as the GitHub repository variable
  `OTTER_POSTHOG_KEY`. The Release workflow passes it to the desktop, web and iPhone builds
  and the iPhone updates (`OTTER_POSTHOG_HOST` overrides the default
  `https://eu.i.posthog.com`). The web app reads it at build time (`__USAGE_KEY__`), the
  iPhone apps from `app.config.ts`'s `extra` (production variant only), which their runtime
  fingerprint skips, so setting or changing the key needs no native build. CI's checks and
  every dev run build without it.
- Where to look: Product analytics in the project: DAU/WAU/MAU and retention on `app_opened`,
  the setup funnel from `first_launch`, feature trends broken down by `platform` and `app`,
  which settings people keep from `settings_snapshot` broken down by a setting's id, and how
  much Otter is used from `day_summary`.
