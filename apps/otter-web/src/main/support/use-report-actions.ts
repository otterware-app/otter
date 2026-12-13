import { ipc } from "@otter/client/bridge";
import { useEffect, useRef, useState } from "react";
import { buildSupportPrompt, supportIssueUrl, type SupportAgent } from "@otter/shared/support";
import { toast } from "@otter/ui/components/toast";
import { appApi } from "../app-api";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import type { SupportDialog } from "./use-support-dialog";
import type { SupportDetails } from "./use-support-details";
import { launchInvestigation } from "./investigation";
import { readDraftFile, screenshotError } from "./report-files";
import {
  applyDraft,
  canContinue,
  detachInvestigation,
  investigate,
  newReport,
  prepareReport,
  reviewReport,
  selectedDiagnostics,
  type ReportForm,
  type Review,
} from "./report";

type Action = "save" | "launch" | "github";

function useReportOperation() {
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  function run<A>(kind: Action, work: Effect.Effect<A, Error>, done: (value: A) => void) {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(kind);
    setError(null);
    const task = Effect.match(work, {
      onSuccess: done,
      onFailure: (err) => setError(err.message),
    });
    void Effect.runPromiseExit(task, { signal: request.signal }).finally(() => {
      if (request.signal.aborted) return;
      pending.current = null;
      setBusy(null);
    });
  }
  return { busy, error, setError, run };
}

function openIssue(form: ReportForm, review: Review) {
  return Effect.gen(function* () {
    const { title, kind } = form.report;
    let url = yield* evaluate(() => supportIssueUrl(title, review.body, kind));
    if (!url) {
      yield* attempt(() => navigator.clipboard.writeText(review.body));
      toast.success("Report copied. Paste it into the GitHub description.");
      url = supportIssueUrl(title, "Paste the report copied from Otter here.", kind)!;
    }
    const target = url;
    yield* attempt(() => window.desktopBridge.openExternal(target));
    if (review.diagnostics || form.screenshot || review.investigation?.session.hasScreenshot)
      toast.success("Attach your diagnostics file and any screenshot on GitHub before submitting.");
  });
}

export type ReportActions = ReturnType<typeof useReportActions>;

export function useReportActions(
  { form, setForm, currentPlatform, setOpen, claim }: SupportDialog,
  details: SupportDetails,
) {
  const { busy, error, setError, run } = useReportOperation();
  const { review, screenshot } = form;
  const session = review?.investigation?.session;
  const diagnostics = selectedDiagnostics(form, details.diagnostics);
  const ready = !busy && !details.loading && canContinue(form);

  function continueReport() {
    if (!ready) return;
    setError(null);
    if (!review) setForm(reviewReport(form, diagnostics));
    else if (review.kind === "findings") setOpen(false);
    else run("github", openIssue(form, review), () => {});
  }

  function save() {
    const { report, body } = prepareReport(form, diagnostics);
    const prompt = buildSupportPrompt(`# ${report.title}\n\n${body}`, false, report);
    run(
      "save",
      attempt(() => appApi.saveSupportReport(prompt)),
      (saved) => {
        if (saved) toast.success("Report saved. Open it in your coding agent to investigate.");
      },
    );
  }

  function saveDiagnostics() {
    if (!diagnostics) return;
    run(
      "save",
      attempt(() =>
        appApi.saveSupportReport(JSON.stringify(diagnostics, null, 2), "Otter diagnostics.json"),
      ),
      (saved) => {
        if (saved) toast.success("Diagnostics saved. Attach the file on GitHub before submitting.");
      },
    );
  }

  function leaveSession(reset: boolean) {
    claim();
    const forget = session
      ? attempt(() => ipc("support:forgetSession", { id: session.id }))
      : Effect.void;
    run("launch", forget, () =>
      setForm(reset ? newReport(currentPlatform) : detachInvestigation(form)),
    );
  }

  function launch(agent: SupportAgent["id"]) {
    if (session || details.loading) return;
    claim();
    run("launch", launchInvestigation(agent, form, diagnostics), (started) => {
      setForm(investigate(started, currentPlatform, screenshot));
      toast.success("Investigation opened in your terminal. Its findings will return here.");
    });
  }

  function importDraft(file: File) {
    claim();
    run(
      "save",
      attempt(() => readDraftFile(file)),
      (draft) => {
        setForm((current) => applyDraft(reviewReport(current, diagnostics), draft));
      },
    );
  }

  function attach(file: File | null) {
    const error = file && screenshotError(file);
    setError(error);
    if (!error) setForm((current) => ({ ...current, screenshot: file }));
  }

  function chooseTerminal(id: string | null) {
    run(
      "save",
      attempt(() => ipc("support:setTerminal", { id })),
      details.setTerminals,
    );
  }

  function copy() {
    if (!review) return;
    const write = attempt(() => navigator.clipboard.writeText(review.body)).pipe(
      Effect.mapError(
        () => new Error("Couldn't copy the report. Select the preview text and copy it."),
      ),
    );
    run("save", write, () => toast.success("Report copied."));
  }

  function showFiles() {
    if (session)
      run(
        "save",
        attempt(() => ipc("support:showFiles", { id: session.id })),
        () => {},
      );
  }

  return {
    busy,
    error,
    setError,
    ready,
    continueReport,
    save,
    saveDiagnostics,
    leaveSession,
    launch,
    importDraft,
    attach,
    chooseTerminal,
    copy,
    showFiles,
  };
}
