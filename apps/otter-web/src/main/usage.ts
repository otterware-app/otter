import type { PostHog } from "posthog-js";
import { agentApi } from "@otter/extension-agents/client/api";
import { mailApi } from "@otter/extension-mail/client/api";
import { otterApi } from "@otter/client/otter-account";
import {
  anonymousEvent,
  bucket,
  type UsageApp,
  type UsageEvent,
  type UsageEvents,
  type UsageProperties,
  type UsageTransport,
} from "@otter/client/usage";
import { releaseChannel } from "@otter/shared/release-channel";

import { EXTENSIONS, extensionEnabled, featureEnabled } from "./extensions/registry";
import { getSidebarLayout } from "./shell/sidebar-layout";
import { getCustomMailboxes } from "./mailboxes";
import { getMailLayout } from "./theme/interface-settings";

const platform = window.desktopBridge.platform;
const app: UsageApp = {
  app: "otter",
  platform: platform === "darwin" ? "mac" : platform === "linux" ? "linux" : "web",
  version: __APP_VERSION__,
  channel: import.meta.env.DEV ? "development" : releaseChannel(__APP_VERSION__),
};

/**
 * PostHog in a release build with a project key (docs/analytics.md); the console in development,
 * which never sends; nothing in a build without a key.
 */
export const usageTransport: UsageTransport | undefined = __USAGE_KEY__
  ? posthogTransport(__USAGE_KEY__)
  : import.meta.env.DEV
    ? {
        app,
        send: (_id, event, properties) => console.info("[usage]", event, properties),
        stop: () => console.info("[usage] stopped"),
      }
    : undefined;

/** Whether this build sends anything: the choice is offered only then. */
export const usageAvailable = usageTransport !== undefined;

function posthogTransport(key: string): UsageTransport {
  let installId = "";
  let client: Promise<PostHog> | null = null;
  // Loaded at the first event, after the user said yes: nothing of PostHog's runs before.
  const load = () =>
    import("posthog-js").then(({ default: posthog }) => {
      posthog.init(key, {
        api_host: __USAGE_HOST__,
        person_profiles: "never",
        persistence: "memory",
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_dead_clicks: false,
        capture_heatmaps: false,
        capture_exceptions: false,
        capture_performance: false,
        rageclick: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_product_tours: true,
        disable_conversations: true,
        disable_web_experiments: true,
        // No remote config, flags or scripts from PostHog: only the batched events go out.
        advanced_disable_flags: true,
        disable_external_dependency_loading: true,
        save_referrer: false,
        before_send: (event) => event && anonymousEvent(event, installId),
      });
      return posthog;
    });
  return {
    app,
    send(id: string, event: UsageEvent, properties: UsageProperties) {
      installId = id;
      client ??= load();
      void client.then((posthog) => posthog.capture(event, properties));
    },
    stop() {
      // What's captured from now is dropped (before_send without an install).
      installId = "";
    },
  };
}

/** What the day's heartbeat says of this device: counts in buckets and kinds, never names. */
export async function usageSnapshot(): Promise<UsageEvents["app_opened"]> {
  const [accounts, otter, agents] = await Promise.all([
    mailApi.listAccounts().catch(() => []),
    otterApi.getState().catch(() => null),
    agentApi.providers().catch(() => null),
  ]);
  const mailboxes = (provider: string) =>
    bucket(accounts.filter((a) => (a.provider ?? "gmail") === provider).length);
  return {
    gmail: mailboxes("gmail"),
    outlook: mailboxes("outlook"),
    imap: mailboxes("imap"),
    custom_mailboxes: bucket(getCustomMailboxes().length),
    otter_account: Boolean(otter?.user),
    agent_kinds: agents?.providers.map((p) => p.kind) ?? [],
    mail_layout: getMailLayout(),
    sidebar_mode: getSidebarLayout().mailboxes,
    plugins: EXTENSIONS.flatMap(
      ({ manifest, mailFeatures, commands, messageActions, paletteSearch, connection }) => {
        if (!extensionEnabled(manifest.id)) return [];
        const ids = mailFeatures?.filter(({ id }) => featureEnabled(id)).map(({ id }) => id) ?? [];
        if (commands || messageActions || paletteSearch || connection) ids.push(manifest.id);
        return ids;
      },
    ),
  };
}
