import { setHost } from "@otter/client/host";
import type { UsageTransport } from "@otter/client/usage";
import { SQLiteStorage } from "expo-sqlite/kv-store";

import { installBridge } from "./bridge.ts";
import { phoneHost } from "./client-host.ts";
import { native } from "./native.ts";
import { phonePlatform } from "./platform.ts";

/** When the app's process started, core was ready and the first list appeared (ms since the epoch). */
export const startup = {
  launchedAt: Math.round(native.launchedAt()),
  coreReadyAt: 0,
  listShownAt: 0,
};

type MobileHostOptions = {
  home: "otter" | "fake" | "fake-mail-benchmark";
  secretsService: string;
  mail?: boolean;
  relayUrl?: string;
  initialStorage?: Record<string, string>;
  errorReports?: boolean;
  usage?: UsageTransport;
};

export function createMobileHost(options: MobileHostOptions) {
  const { home } = options;
  const fake = home !== "otter";
  const kv = new SQLiteStorage(`${home}-storage.db`);
  for (const [key, value] of Object.entries(options.initialStorage ?? {})) {
    if (kv.getItemSync(key) === null) kv.setItemSync(key, value);
  }
  // Screens read preferences as they render (`useSyncExternalStore`): from memory, not SQLite.
  const kept = new Map<string, string | null>();
  const storage = {
    get(key: string) {
      if (!kept.has(key)) kept.set(key, kv.getItemSync(key));
      return kept.get(key)!;
    },
    set(key: string, value: string) {
      kv.setItemSync(key, value);
      kept.set(key, value);
    },
  };
  const platform = phonePlatform({
    home,
    mail: options.mail && !fake,
    backgroundCheckpoints: options.mail,
    secretsService: fake ? `${options.secretsService}.fake` : options.secretsService,
    relayUrl: options.relayUrl,
    errorReports: options.errorReports,
  });
  setHost({
    ...phoneHost(storage, options.usage),
    releaseTrack: () => (__DEV__ ? "dev" : "stable"),
  });
  return {
    platform,
    connect(rpc: import("@otter/contracts/rpc/transport").Port) {
      installBridge({ appVersion: platform.appVersion, storage, rpc });
      startup.coreReadyAt = Date.now();
    },
  };
}
