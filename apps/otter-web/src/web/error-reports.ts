import { init } from "@sentry/browser";
import type { Envelope, Event, EventEnvelopeHeaders, EventItem } from "@sentry/core";
import {
  ConsentGate,
  errorReportOptions,
  reportEnvironment,
  SENTRY_DSN,
} from "@otter/shared/error-reports";

export const webReportsAvailable = Boolean(SENTRY_DSN.web) && __ERROR_REPORTS__;
export const webConsent = new ConsentGate();

function isReport(envelope: Envelope): envelope is [EventEnvelopeHeaders, [EventItem]] {
  const items = envelope[1];
  const type = items[0]?.[0].type;
  return items.length === 1 && (type === "event" || type === "transaction");
}

export function startWorkerReports(post: (event: Event) => void) {
  if (!webReportsAvailable) return;
  return init({
    ...errorReportOptions({
      dsn: SENTRY_DSN.web,
      version: __APP_VERSION__,
      environment: reportEnvironment(__APP_VERSION__, import.meta.env.PROD),
    }),
    defaultIntegrations: false,
    parentSpanIsAlwaysRootSpan: false,
    transport: () => ({
      async send(envelope) {
        if (isReport(envelope)) {
          const [{ trace }, [[, event]]] = envelope;
          post({ ...event, sdkProcessingMetadata: { dynamicSamplingContext: trace } });
        }
        return {};
      },
      flush: async () => true,
    }),
  });
}
