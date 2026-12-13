import { DownloadIcon, FileJsonIcon, TerminalIcon } from "lucide-react";
import { MAX_SUPPORT_BODY } from "@otter/shared/support";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { Button } from "@otter/ui/components/button";
import { Textarea } from "@otter/ui/components/textarea";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ReportActions } from "./use-report-actions";
import { applyDraft, keepEdits, type ReportForm } from "./report";

export function ReviewReport({
  form,
  onChange,
  actions,
  inputRef,
}: {
  form: ReportForm;
  onChange: Dispatch<SetStateAction<ReportForm>>;
  actions: ReportActions;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const { report, review, screenshot } = form;
  if (!review) return null;
  const { kind: draftKind, body, investigation, diagnostics: reportDiagnostics } = review;
  const session = investigation?.session;
  const pendingDraft = investigation?.pending;
  const { busy, leaveSession, saveDiagnostics } = actions;
  return (
    <>
      {session || draftKind === "findings" ? (
        <div className="flex flex-col gap-2 text-body text-muted-foreground">
          <p role="status" className="flex items-center gap-2">
            <TerminalIcon className="size-4 shrink-0" />
            {pendingDraft
              ? "An agent draft is ready. Your edits have been kept."
              : investigation?.waiting
                ? "Continue in your terminal. The agent’s draft will appear here."
                : draftKind === "findings"
                  ? "The agent recommends no new issue."
                  : "The agent’s draft is ready to review."}
          </p>
          {pendingDraft ? (
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={!!busy}
                onClick={() => onChange(applyDraft(form, pendingDraft))}
              >
                Use agent draft
              </Button>
              <Button size="sm" disabled={!!busy} onClick={() => onChange(keepEdits(form))}>
                Keep my edits
              </Button>
            </div>
          ) : investigation?.waiting ? (
            <div>
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={!!busy}
                onClick={() => leaveSession(false)}
              >
                Use current report
              </Button>
            </div>
          ) : draftKind === "findings" && session ? (
            <div>
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={!!busy}
                onClick={() =>
                  onChange(
                    applyDraft(form, {
                      title: session.report.title,
                      body: session.body,
                      kind: "issue",
                    }),
                  )
                }
              >
                Use original report
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <Field label="Title">
        <Input
          disabled={!!busy}
          value={report.title}
          maxLength={160}
          onChange={(event) => {
            const title = event.target.value;
            onChange((current) => ({ ...current, report: { ...current.report, title } }));
          }}
        />
      </Field>
      <Field label={draftKind === "findings" ? "Findings" : "Description"}>
        <Textarea
          ref={inputRef}
          disabled={!!busy}
          className="max-h-96 min-h-44"
          maxLength={MAX_SUPPORT_BODY}
          value={body}
          onChange={(event) => {
            const body = event.target.value;
            onChange((current) =>
              current.review ? { ...current, review: { ...current.review, body } } : current,
            );
          }}
        />
      </Field>
      {reportDiagnostics ? (
        <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-2">
            <FileJsonIcon className="size-4" />
            Diagnostics file
          </span>
          <Button size="xs" variant="ghost-muted" disabled={!!busy} onClick={saveDiagnostics}>
            <DownloadIcon />
            Download
          </Button>
        </div>
      ) : null}
      {draftKind === "issue" ? (
        <p className="text-xs text-muted-foreground">
          GitHub issues are public.
          {reportDiagnostics || screenshot || session?.hasScreenshot
            ? " Attach selected files in GitHub before submitting."
            : ""}
        </p>
      ) : null}
    </>
  );
}
