import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { useSyncExternalStore } from "react";

import { ipc, listen } from "./bridge.ts";
import { host } from "./host.ts";

/** How many of something, never the number itself. */
export type Bucket = "0" | "1" | "2-3" | "4+";

export function bucket(count: number): Bucket {
  return count <= 0 ? "0" : count === 1 ? "1" : count <= 3 ? "2-3" : "4+";
}

/** The range a count falls in, between `edges`: [1, 5] gives "0", "1-4", "5+". */
export function range(count: number, edges: readonly number[]): string {
  const i = edges.findIndex((edge) => count < edge);
  if (i === -1) return `${edges.at(-1)}+`;
  const low = i === 0 ? 0 : edges[i - 1];
  return low === edges[i] - 1 ? String(low) : `${low}-${edges[i] - 1}`;
}

const COUNTS = [1, 5, 20, 50, 100];
const MINUTES = [5, 30, 120, 300];

/** What's tallied through a day, sent as `day_summary` when the next day begins. */
export const ACTIVITIES = [
  "conversations_opened",
  "archived",
  "trashed",
  "starred",
  "labelled",
  "agent_chats_opened",
] as const;
export type Activity = (typeof ACTIVITIES)[number];

/** Settings counted (changes, and each day's values): switches and choices, never text or lists. */
const TRACKED_SETTINGS = [
  "notificationsMode",
  "agentNotificationsMode",
  "calendarReminders",
  "calendarMenuBar",
  "calendarMenuBarHours",
  "syncIntervalSeconds",
  "launchAtLogin",
  "dockBadgeEnabled",
  "autoTranslate",
  "errorReports",
  "otter:theme-source",
  "otter:contrast",
  "otter:glass-opacity",
  "otter:interface-font-size",
  "otter:reading-width",
  "otter:group-messages-by-day",
  "otter:full-width-rows",
  "otter:unread-style",
  "otter:full-width-messages",
  "otter:mail-layout",
  "otter:open-messages-with-arrows",
  "otter:mark-read-delay",
  "gmail:panel-animation-duration",
  "gmail:advance-direction",
  "assistant:follow-up-behavior",
  "assistant:auto-settle-days",
  "calendar:week-start",
  "calendar:show-weekends",
  "calendar:show-week-numbers",
  "calendar:show-declined",
  "calendar:time-format",
  "calendar:meetings-by-default",
  "browser:solve-captchas",
] as const;
type TrackedSetting = (typeof TRACKED_SETTINGS)[number];

export type MailProvider = "gmail" | "outlook" | "imap";
/** Why adding a mailbox didn't finish, from its error: never the error's text. */
export type ConnectFailure = "cancelled" | "auth" | "network" | "duplicate" | "invalid" | "other";

/** Every event Otter sends and what each may say (docs/analytics.md). Nothing else leaves. */
export type UsageEvents = {
  app_opened: {
    gmail?: Bucket;
    outlook?: Bucket;
    imap?: Bucket;
    custom_mailboxes?: Bucket;
    otter_account?: boolean;
    agent_kinds?: string[];
    mail_layout?: string;
    sidebar_mode?: string;
    plugins?: string[];
  };
  first_launch: {};
  setup_step: { step: string };
  mailbox_added: { provider: MailProvider };
  mailbox_connect_failed: { provider: MailProvider; reason: ConnectFailure };
  mailbox_removed: { provider: MailProvider };
  first_sync_done: {};
  first_conversation_opened: {};
  agent_added: { agent_kind: string };
  agent_removed: { agent_kind: string };
  setup_finished: {};
  usage_enabled: { from: UsageSource };
  day_summary: { [A in Activity]?: string } & { active_minutes?: string; spaces?: string[] };
  settings_snapshot: { [S in TrackedSetting]?: string | boolean };
  search: {};
  compose_opened: {};
  reply_opened: { kind: "reply" | "reply_all" | "forward" };
  message_sent: {};
  send_scheduled: {};
  undo: {};
  snooze: {};
  command_palette_opened: {};
  command_run: { command: string };
  browser_opened: {};
  calendar_opened: {};
  event_created: {};
  agent_turn_started: { agent_kind: string };
  approval_answered: { decision: "once" | "session" | "always" | "deny" };
  question_answered: {};
  call_started: {};
  plugin_used: { plugin: string; action: string };
  scheduled_task_created: {};
  alias_mailbox_created: {};
  custom_mailbox_created: {};
  setting_changed: { setting: string; value: string | boolean };
};

export type UsageEvent = keyof UsageEvents;
type Value = string | boolean | string[];
export type UsageProperties = Record<string, Value>;

const ALLOWED: { [E in UsageEvent]: readonly (keyof UsageEvents[E])[] } = {
  app_opened: [
    "gmail",
    "outlook",
    "imap",
    "custom_mailboxes",
    "otter_account",
    "agent_kinds",
    "mail_layout",
    "sidebar_mode",
    "plugins",
  ],
  first_launch: [],
  setup_step: ["step"],
  mailbox_added: ["provider"],
  mailbox_connect_failed: ["provider", "reason"],
  mailbox_removed: ["provider"],
  first_sync_done: [],
  first_conversation_opened: [],
  agent_added: ["agent_kind"],
  agent_removed: ["agent_kind"],
  setup_finished: [],
  usage_enabled: ["from"],
  day_summary: [...ACTIVITIES, "active_minutes", "spaces"],
  settings_snapshot: TRACKED_SETTINGS,
  search: [],
  compose_opened: [],
  reply_opened: ["kind"],
  message_sent: [],
  send_scheduled: [],
  undo: [],
  snooze: [],
  command_palette_opened: [],
  command_run: ["command"],
  browser_opened: [],
  calendar_opened: [],
  event_created: [],
  agent_turn_started: ["agent_kind"],
  approval_answered: ["decision"],
  question_answered: [],
  call_started: [],
  plugin_used: ["plugin", "action"],
  scheduled_task_created: [],
  alias_mailbox_created: [],
  custom_mailbox_created: [],
  setting_changed: ["setting", "value"],
};

/** The heartbeat once a day; the setup funnel once per install (and per provider or kind). */
const ONCE: Partial<Record<UsageEvent, "day" | "ever">> = {
  app_opened: "day",
  first_launch: "ever",
  setup_step: "ever",
  mailbox_added: "ever",
  first_sync_done: "ever",
  first_conversation_opened: "ever",
  agent_added: "ever",
  setup_finished: "ever",
};

/** Where a yes came from: the setup step, the card that asks, or Settings. */
export type UsageSource = "setup" | "prompt" | "settings";

/** What the app is, on every event: the transport's `app`. */
export type UsageApp = {
  app: "otter" | "mail" | "agents";
  platform: "mac" | "linux" | "web" | "ios";
  version: string;
  channel: "stable" | "nightly" | "development";
};

/**
 * Where events go, set by each app on its host (PostHog in a release build, the console in
 * development). It's asked only after the user said yes, so nothing loads or connects before.
 */
export type UsageTransport = {
  app: UsageApp;
  send(installId: string, event: UsageEvent, properties: UsageProperties): void;
  /** The user said no: drop what's queued and forget the install. */
  stop(): void;
};

/** A word, never text: no spaces, no `@` or `/`, so no address, name, path or URL fits. */
const ID = /^[\w.:+-]{1,48}$/;
const KEY = "otter:usage";
const DAY_KEY = "otter:usage-day";
const MAX_HELD = 20;
/** A guard against a bug sending in a loop: no one uses Otter 300 times in a day. */
const MAX_PER_DAY = 300;

const readSaved = S.decodeUnknownSync(
  S.fromJsonString(
    S.StructWithRest(
      S.Struct({
        id: S.String,
        day: S.optional(S.String),
        once: S.optional(S.mutable(S.Array(S.String))),
      }),
      [S.Record(recordKey, S.Unknown)],
    ),
  ),
);
const readDay = S.decodeUnknownSync(
  S.fromJsonString(
    S.StructWithRest(
      S.Struct({
        day: S.String,
        minutes: S.Finite,
        spaces: S.mutable(S.Array(S.String)),
        counts: S.Record(recordKey, S.Finite),
      }),
      [S.Record(recordKey, S.Unknown)],
    ),
  ),
);
type Saved = { id: string; day?: string; once?: string[] };
type Pending = { event: UsageEvent; properties: UsageProperties };

/** The user's choice: undefined until core says it, null until they're asked. */
let choice: boolean | null | undefined;
type ChoiceWrite = { observed?: boolean | null };
let savingChoice: ChoiceWrite | undefined;
// A failed opt-out must not be reversed by an unrelated settings snapshot.
let localOptOut = false;
let held: Pending[] = [];
let sent = { day: "", count: 0 };
let following = false;

const transport = (): UsageTransport | undefined => {
  try {
    return host().usage;
  } catch {
    return undefined;
  }
};

type Args<E extends UsageEvent> = {} extends UsageEvents[E]
  ? [properties?: UsageEvents[E]]
  : [properties: UsageEvents[E]];

/** Counts one use, if the user said yes. Only allowed properties with plain values are kept. */
export function track<E extends UsageEvent>(event: E, ...[properties]: Args<E>): void {
  if (!transport() || choice === false || choice === null) return;
  const pending = { event, properties: allowed(event, properties ?? {}) };
  if (choice === undefined) {
    if (held.length < MAX_HELD) held.push(pending);
    return;
  }
  send(pending);
}

/** A setting the user changed, when it's one of the counted ones. */
export function trackSetting(setting: string, value: unknown): void {
  const v = settingValue(value);
  if ((TRACKED_SETTINGS as readonly string[]).includes(setting) && v !== undefined)
    track("setting_changed", { setting, value: v });
}

function settingValue(value: unknown): string | boolean | undefined {
  if (value === "true" || value === "false") return value === "true";
  if (typeof value === "number") return String(value);
  return typeof value === "boolean" || typeof value === "string" ? value : undefined;
}

/** Each counted setting's value on this device; "default" where it was never set. */
async function settingsSnapshot(): Promise<UsageEvents["settings_snapshot"]> {
  const core: Record<string, unknown> = await ipc("settings:get").catch(() => ({}));
  const snapshot: Record<string, string | boolean> = {};
  for (const key of TRACKED_SETTINGS) {
    const value = Object.hasOwn(core, key) ? core[key] : host().storage.get(key);
    snapshot[key] = settingValue(value) ?? "default";
  }
  return snapshot;
}

/** One more of something done today, for the next day's `day_summary`. */
export function count(activity: Activity): void {
  tally((day) => {
    day.counts[activity] = (day.counts[activity] ?? 0) + 1;
  });
}

/**
 * A space used today (`mail`, `calendar`, `agents`, a plugin's workspace…); `beside` for a panel
 * beside it (the browser), which isn't where a new day starts.
 */
export function countSpace(space: string, beside = false): void {
  if (!ID.test(space)) return;
  if (!beside) shownSpace = space;
  tally((day) => {
    if (!day.spaces.includes(space) && day.spaces.length < 16) day.spaces.push(space);
  });
}

/** The space last shown: where a new day starts, until the app moves. */
let shownSpace: string | null = null;

type Day = {
  day: string;
  counts: Partial<Record<Activity, number>>;
  minutes: number;
  spaces: string[];
};

/** Changes today's tally, once an earlier day's is sent. */
function tally(change: (day: Day) => void): void {
  if (choice !== true || !transport()) return;
  try {
    const now = today();
    let day = loadDay();
    if (day && day.day !== now) {
      summarize(day);
      day = null;
    }
    day ??= { day: now, counts: {}, minutes: 0, spaces: shownSpace ? [shownSpace] : [] };
    change(day);
    host().storage.set(DAY_KEY, JSON.stringify(day));
  } catch {}
}

function summarize(day: Day): void {
  const summary: Record<string, string | string[]> = {
    active_minutes: range(day.minutes, MINUTES),
    spaces: day.spaces,
  };
  for (const activity of ACTIVITIES) summary[activity] = range(day.counts[activity] ?? 0, COUNTS);
  track("day_summary", summary);
}

function loadDay(): Day | null {
  try {
    return readDay(host().storage.get(DAY_KEY) || "null");
  } catch {
    return null;
  }
}

function allowed(event: UsageEvent, properties: object): UsageProperties {
  const keys = ALLOWED[event] as readonly string[];
  const out: UsageProperties = {};
  for (const [key, value] of Object.entries(properties)) {
    if (!keys.includes(key)) continue;
    if (typeof value === "boolean") out[key] = value;
    else if (typeof value === "string" && ID.test(value)) out[key] = value;
    else if (Array.isArray(value))
      out[key] = [...new Set(value.filter((v): v is string => typeof v === "string" && ID.test(v)))]
        .sort()
        .slice(0, 16);
  }
  return out;
}

function send({ event, properties }: Pending): void {
  // Best effort: counting never fails what was counted (a send core already took).
  try {
    const to = transport();
    const day = today();
    if (sent.day !== day) sent = { day, count: 0 };
    if (!to || sent.count >= MAX_PER_DAY) return;
    const saved = load() ?? { id: crypto.randomUUID() };
    const once = ONCE[event];
    if (once === "day") {
      if (saved.day === day) return;
      saved.day = day;
    } else if (once === "ever") {
      const key = [event, ...Object.values(properties).map(String)].join(":");
      if (saved.once?.includes(key)) return;
      saved.once = [...(saved.once ?? []), key];
    }
    host().storage.set(KEY, JSON.stringify(saved));
    sent.count += 1;
    to.send(saved.id, event, { ...to.app, ...properties });
  } catch {}
}

function load(): Saved | null {
  try {
    return readSaved(host().storage.get(KEY) || "null");
  } catch {
    return null;
  }
}

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

function follow(next: boolean | null): void {
  if (next === choice) return;
  const was = choice;
  choice = next;
  for (const listener of listeners) listener();
  const pending = held;
  held = [];
  if (next) {
    for (const p of pending) send(p);
    return;
  }
  if (was) transport()?.stop();
  // Only a no forgets the install: once answered, a choice never goes back to unasked.
  if (next === null) return;
  if (load()) host().storage.set(KEY, "");
  if (loadDay()) host().storage.set(DAY_KEY, "");
}

const listeners = new Set<() => void>();

/** The user's choice on this device: undefined while loading, null until they're asked. */
export function useUsageChoice(): boolean | null | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => choice,
  );
}

/**
 * The day's heartbeat: at launch, on a yes, and when the app comes back to the front, the first
 * of each day sends the last day's summary, what this device has set up (`collect`) and the
 * settings' values. Each minute in front is tallied for the summary.
 */
export function startHeartbeat(collect: () => Promise<UsageEvents["app_opened"]>): void {
  let collecting = false;
  const beat = () => {
    if (choice !== true || collecting || load()?.day === today()) return;
    collecting = true;
    tally(() => {});
    collect()
      .then(async (properties) => {
        track("app_opened", properties);
        track("settings_snapshot", await settingsSnapshot());
      })
      .catch(() => {})
      .finally(() => {
        collecting = false;
      });
  };
  listeners.add(beat);
  host().onFocusChange(beat);
  beat();
  // In front past midnight, the new day's heartbeat goes without waiting for a focus change.
  setInterval(() => {
    if (!host().focused()) return;
    tally((day) => {
      day.minutes += 1;
    });
    beat();
  }, 60_000);
}

/** Follows the choice core keeps (settings' `usageAnalytics`, synced with the Otter account). */
export async function startUsage(): Promise<void> {
  if (following || !transport()) return;
  following = true;
  let changed = false;
  listen("settings:changed", (settings) => {
    changed = true;
    const next = settings?.usageAnalytics ?? null;
    if (savingChoice) savingChoice.observed = next;
    if (next && (savingChoice || localOptOut)) return;
    follow(next);
  });
  const settings = await ipc("settings:get").catch(() => undefined);
  if (!changed && settings && choice === undefined) follow(settings.usageAnalytics ?? null);
}

/** Stop immediately on a no. A yes permits sending only once core confirms the write. */
export async function chooseUsage(yes: boolean, from: UsageSource): Promise<void> {
  const write: ChoiceWrite = {};
  savingChoice = write;
  const was = choice;
  try {
    if (!yes) {
      localOptOut = true;
      follow(false);
    } else if (choice === undefined) {
      follow(null);
    }
    const saved = await ipc("settings:set", { usageAnalytics: yes });
    if (savingChoice !== write) return;
    if (saved.usageAnalytics !== yes) throw new Error("Usage choice was not saved.");
    if (yes && write.observed !== undefined && !write.observed) return;
    localOptOut = false;
    follow(yes);
    if (yes && !was) track("usage_enabled", { from });
  } finally {
    if (savingChoice === write) savingChoice = undefined;
  }
}

/**
 * Rebuilds an SDK's event from what Otter allows, for its `before_send`: nothing the SDK adds
 * survives, and none of its own events (`$pageview`, `$autocapture`, `$exception`…) are sent.
 */
export function anonymousEvent<
  T extends {
    event: string;
    properties?: Record<string, unknown>;
    $set?: unknown;
    $set_once?: unknown;
  },
>(event: T, installId: string): T | null {
  if (!installId || !Object.hasOwn(ALLOWED, event.event)) return null;
  const { $set: _set, $set_once: _setOnce, ...rest } = event;
  const properties: Record<string, unknown> = {
    distinct_id: installId,
    $process_person_profile: false,
    $geoip_disable: true,
  };
  for (const key of SENT) {
    const value = event.properties?.[key];
    if (value !== undefined) properties[key] = value;
  }
  return { ...rest, properties } as T;
}

const SENT: ReadonlySet<string> = new Set([
  "token",
  "$lib",
  "$lib_version",
  "app",
  "platform",
  "version",
  "channel",
  ...Object.values(ALLOWED).flat(),
]);
