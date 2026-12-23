import { otterApi } from "@otter/client/otter-account";
import { getSyncedPreference } from "@otter/client/preferences";
import { settingsApi } from "@otter/client/settings";
import { bucket, startHeartbeat, startUsage, type UsageEvents } from "@otter/client/usage";
import { runsOn } from "@otter/contracts/extensions";
import { hostLayer, startCore } from "@otter/core";
import { mailApi } from "@otter/extension-mail/client/api";
import { parseCustomMailboxes } from "@otter/extension-mail/client/custom-mailboxes";
import { startPhoneReports, followPhoneReports } from "@otter/mobile/error-reports";
import { watchLongTasks } from "@otter/mobile/long-tasks";
import { native } from "@otter/mobile/native";
import { createMobileHost } from "@otter/mobile/start";
import { installAppUpdateChecks } from "@otter/mobile/updates";
import { phoneUsage } from "@otter/mobile/usage";

import { demo } from "./account/demo.ts";
import { importSwiftMailState } from "./account/migration.ts";
import { mobileExtensions } from "./extensions";

export const fake = process.env.EXPO_PUBLIC_OTTER_DATA === "fake" || demo;
const benchmarkMode = fake ? process.env.EXPO_PUBLIC_OTTER_MAIL_BENCHMARK : undefined;
export const benchmark = benchmarkMode === "1" || benchmarkMode === "auto";
export let benchmarkMailbox:
  | {
      accountId: string;
      auto: boolean;
      stageChanges(count: number): Promise<void>;
    }
  | undefined;

const reports = startPhoneReports("mail", { fake, demo });
export const errorReportsAvailable = Boolean(reports);
installAppUpdateChecks();

const usage = phoneUsage("mail", { fake });
/** Whether this build sends anonymous usage: the choice is offered only then. */
export const usageAvailable = usage !== undefined;

if (benchmark) watchLongTasks(native.currentThreadCpuMs);
const legacy = fake ? undefined : native.existingMailSettings();

async function startMail() {
  const host = createMobileHost({
    home: benchmark ? "fake-mail-benchmark" : fake ? "fake" : "otter",
    secretsService: "dev.otterware.mail",
    mail: true,
    initialStorage: legacy?.ui,
    relayUrl: __DEV__ ? process.env.EXPO_PUBLIC_OTTER_RELAY_URL : undefined,
    errorReports: errorReportsAvailable,
    usage,
  });
  const fixtures = fake ? await import("@otter/core/fake") : undefined;
  const demo = fixtures
    ? await fixtures.withFakeServices(host.platform, {
        gmailMessages: benchmark ? 50_000 : undefined,
      })
    : undefined;
  const platform = demo ?? host.platform;
  const extensions = mobileExtensions.filter((extension) => runsOn(extension.manifest, "ios"));
  if (legacy) await importSwiftMailState(platform.files, legacy);
  const core = await startCore(
    hostLayer(platform, ["mail"]),
    fixtures ? fixtures.withFakeAgents(extensions) : extensions,
  );
  host.connect(core);
  if (reports) followPhoneReports(reports);
  startUsage();
  startHeartbeat(usageSnapshot);
  if (!benchmark || !fixtures || !demo) return;
  // A fresh install would ask for notifications at the replay's first new mail, mid-measurement.
  await settingsApi.set({ notificationsMode: "off" });
  const { largeGmailAccountId } = fixtures;
  benchmarkMailbox = {
    accountId: largeGmailAccountId,
    auto: benchmarkMode === "auto",
    async stageChanges(count) {
      await demo.stageLargeGmailChanges(largeGmailAccountId, count);
    },
  };
}

export const coreStarted = startMail();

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
