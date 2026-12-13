import { followReportConfig } from "@otter/client/follow-state";
import {
  ConsentGate,
  errorReportOptions,
  reportEnvironment,
  SENTRY_DSN,
} from "@otter/shared/error-reports";
import * as Sentry from "@sentry/react-native";
import Constants from "expo-constants";

const version = Constants.expoConfig?.version ?? "0.0.0";
const build = Constants.expoConfig?.ios?.buildNumber ?? "0";

/** Start before core so consent can cover a failure during startup. */
export function startPhoneReports(
  app: "agents" | "mail",
  { fake, demo = false }: { fake: boolean; demo?: boolean },
) {
  const dsn = SENTRY_DSN[app];
  const available =
    Boolean(dsn) &&
    !demo &&
    (__DEV__ ? process.env.EXPO_PUBLIC_OTTER_ERROR_REPORTS === "1" : !fake);
  if (!available) return false;

  const gate = new ConsentGate((event) => Sentry.getClient()?.sendEvent(event as Sentry.Event));
  Sentry.init({
    ...errorReportOptions({
      dsn,
      version,
      // What scripts/sentry-release-ios.ts creates for each release.
      release: `otter-${app}-ios@${version}+${build}`,
      environment: reportEnvironment(version, !__DEV__),
      allowed: gate.allowed,
    }),
    dist: build,
    integrations: [Sentry.expoRouterIntegration()],
    // They show mail, which Google's Limited Use rules keep people from reading.
    attachScreenshot: false,
    attachViewHierarchy: false,
    enableUserInteractionTracing: true,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    // Its hang tracker reads frames that stop while the app is idle as a blocked main thread
    // (getsentry/sentry-cocoa#8317, OTTER-MAIL-IOS-5); iOS's own hang reports don't.
    enableAppHangTracking: false,
    // The watchdog observer writes scope changes to disk. MetricKit still reports iOS diagnostics.
    enableWatchdogTerminationTracking: false,
    enableMetricKit: true,
  } as Sentry.ReactNativeOptions);
  return gate;
}

export function followPhoneReports(gate: ConsentGate) {
  return followReportConfig((config) => {
    Sentry.setUser(config.user);
    Sentry.setContext("install", { reportId: config.reportId });
    gate.set(config.enabled);
  });
}
