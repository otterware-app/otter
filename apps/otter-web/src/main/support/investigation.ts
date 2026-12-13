import { ipc } from "@otter/client/bridge";
import type {
  SupportDraft,
  SupportSession,
  SupportAgent,
  SupportDiagnostics,
} from "@otter/shared/support";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { prepareReport, type ReportForm } from "./report";

/** Keep a connected session alive when the dialog closes. A newer session cancels the waiter. */
export function pollDraft(
  session: SupportSession,
  receive: (result: SupportDraft | Error | null) => void,
  signal: AbortSignal,
) {
  const poll = attempt(() => ipc("support:readDraft", { id: session.id })).pipe(
    Effect.match({ onSuccess: receive, onFailure: receive }),
    Effect.repeat(Schedule.spaced(2_000)),
  );
  return Effect.runPromiseExit(poll, { signal });
}

export function launchInvestigation(
  agent: SupportAgent["id"],
  form: ReportForm,
  diagnostics: SupportDiagnostics | null,
) {
  const request = prepareReport(form, diagnostics);
  return Effect.gen(function* () {
    const file = form.screenshot;
    const screenshot = file
      ? {
          mime: file.type,
          bytes: new Uint8Array(yield* attempt(() => file.arrayBuffer())),
        }
      : undefined;
    return yield* attempt(() => ipc("support:launchAgent", { agent, ...request, screenshot }));
  });
}
