import { getActiveSpan, getTraceData } from "@sentry/core";
import { layerTracer } from "@sentry/effect/tracer";
import * as ErrorReporter from "effect/ErrorReporter";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { reportLog, wasLogged } from "./error-reports.ts";

const reporter: ErrorReporter.ErrorReporter = {
  [ErrorReporter.TypeId]: ErrorReporter.TypeId,
  report({ cause }) {
    for (const reason of cause.reasons) {
      if (reason._tag === "Interrupt") continue;
      const error = reason._tag === "Fail" ? reason.error : reason.defect;
      // RpcServer reports every failed call, also one its handler chose to log as a warning.
      if (ErrorReporter.isIgnored(error) || wasLogged(error)) continue;
      reportLog("error", "effect", error instanceof Error ? error.message : "Effect failed", error);
    }
  },
};

const logger = Logger.make(({ logLevel, message, cause }) => {
  const level =
    logLevel === "Error" || logLevel === "Fatal"
      ? "error"
      : logLevel === "Warn"
        ? "warn"
        : logLevel === "Info"
          ? "info"
          : "debug";
  const values = Array.isArray(message) ? message : [message];
  const reason = cause.reasons.find((item) => item._tag !== "Interrupt");
  const error = reason
    ? reason._tag === "Fail"
      ? reason.error
      : reason.defect
    : values.find((item) => item instanceof Error);
  const text = values.find((item) => typeof item === "string");
  if (text || error) reportLog(level, "effect", text ?? "Effect failed", error);
});

export function relayTraceHeaders() {
  const span = getActiveSpan();
  if (!span) return;
  const { "sentry-trace": trace, baggage } = getTraceData({ span });
  if (!trace || !baggage) return;
  return {
    "sentry-trace": trace,
    baggage: baggage
      .split(",")
      .filter((part) =>
        /^sentry-(?:org_id|trace_id|public_key|sampled|sample_rate|sample_rand)=/.test(part),
      )
      .join(","),
  };
}

export const effectReports = Layer.mergeAll(
  layerTracer,
  ErrorReporter.layer([reporter], { mergeWithExisting: true }),
  Logger.layer([logger], { mergeWithExisting: true }),
);
