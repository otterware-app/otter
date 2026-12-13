import { mobileExtensions } from "./extensions";
import { mailApi } from "@otter/client/mail/api";
import { parseCustomMailboxes } from "@otter/client/mail/custom-mailboxes";
import { otterApi } from "@otter/client/otter-account";
import { getSyncedPreference } from "@otter/client/preferences";
import { bucket, startHeartbeat, startUsage, type UsageEvents } from "@otter/client/usage";
import { demo } from "@otter/mobile/demo";
import { native } from "@otter/mobile/native";
import { watchLongTasks } from "@otter/mobile/long-tasks";
import { startMobileCore } from "@otter/mobile/start";
import { installAppUpdateChecks } from "@otter/mobile/updates";
import { phoneUsage } from "@otter/mobile/usage";

import { importSwiftMailState } from "./account/migration.ts";
import { startPhoneReports, followPhoneReports } from "@otter/mobile/error-reports";

export const fake = process.env.EXPO_PUBLIC_OTTER_DATA === "fake" || demo;
const benchmarkMode = fake ? process.env.EXPO_PUBLIC_OTTER_MAIL_BENCHMARK : undefined;
export const benchmark = benchmarkMode === "1" || benchmarkMode === "auto";
/** `pnpm bench:mobile:mail`: the list scrolls itself, the replay follows first sync, and the results go to a file. */
export const autoBenchmark = benchmarkMode === "auto";
export let benchmarkAccountId: string | undefined;

const reports = startPhoneReports("mail", { fake, demo });
export const errorReportsAvailable = Boolean(reports);
installAppUpdateChecks();

const usage = phoneUsage("mail", { fake });
/** Whether this build sends anonymous usage: the choice is offered only then. */
export const usageAvailable = usage !== undefined;

if (benchmark) watchLongTasks(native.currentThreadCpuMs);
const legacy = fake ? undefined : native.existingMailSettings();

export const coreStarted = startMobileCore({
  secretsService: "dev.otterware.mail",
  modules: ["mail"],
  extensions: mobileExtensions,
  fake,
  prepare: legacy ? (platform) => importSwiftMailState(platform, legacy) : undefined,
  initialStorage: legacy?.ui,
  relayUrl: __DEV__ ? process.env.EXPO_PUBLIC_OTTER_RELAY_URL : undefined,
  fakeGmailMessages: benchmark ? 50_000 : undefined,
  errorReports: errorReportsAvailable,
  usage,
}).then(async () => {
  if (reports) followPhoneReports(reports);
  startUsage();
  startHeartbeat(usageSnapshot);
  if (!benchmark) return;
  // A fresh install would ask for notifications at the replay's first new mail, mid-measurement.
  await mailApi.setSyncSettings({ notificationsMode: "off" });
  benchmarkAccountId = (await import("@otter/core/fake")).largeGmailAccountId;
});

function customMailboxes(): number {
  try {
    return parseCustomMailboxes(JSON.parse(getSyncedPreference("mail:custom-mailboxes") ?? "null"))
      .length;
  } catch {
    return 0;
  }
}

/** What the day's heartbeat says of this phone: mailboxes in buckets, never which. */
async function usageSnapshot(): Promise<UsageEvents["app_opened"]> {
  const [accounts, otter] = await Promise.all([
    mailApi.listAccounts().catch(() => []),
    otterApi.getState().catch(() => null),
  ]);
  const mailboxes = (provider: string) =>
    bucket(accounts.filter((a) => (a.provider ?? "gmail") === provider).length);
  return {
    gmail: mailboxes("gmail"),
    outlook: mailboxes("outlook"),
    imap: mailboxes("imap"),
    custom_mailboxes: bucket(customMailboxes()),
    otter_account: Boolean(otter?.user),
  };
}
