import { useRef } from "react";
import { ImagePlusIcon } from "lucide-react";
import { SUPPORT_PLATFORMS, SUPPORT_TYPES } from "@otter/shared/support";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@otter/ui/components/dialog";
import { Button } from "@otter/ui/components/button";
import { DescribeReport } from "./describe-report";
import { ReportMenu, ReviewMenu } from "./report-menus";
import { ReviewReport } from "./review-report";
import { ScreenshotPreview } from "./screenshot-preview";
import { useReportActions } from "./use-report-actions";
import { useSupportDetails } from "./use-support-details";
import { useSupportDialog } from "./use-support-dialog";

export function requestProblemReport(): void {
  // Let the originating menu close before the dialog takes focus.
  setTimeout(() => window.dispatchEvent(new Event("otter:report-problem")), 0);
}

export function ReportProblemDialog() {
  const dialog = useSupportDialog();
  const { open, setOpen, form, setForm, currentPlatform } = dialog;
  const { review, screenshot, report } = form;
  const details = useSupportDetails(open, !review && report.platform === currentPlatform);
  const actions = useReportActions(dialog, details);
  const { busy, continueReport, ready, setError } = actions;
  const session = review?.investigation?.session;
  const error =
    actions.error ??
    review?.investigation?.error ??
    (details.unavailable && report.platform === currentPlatform
      ? "Diagnostics couldn't be collected. You can still report the problem."
      : null);
  const imageInput = useRef<HTMLInputElement>(null);
  const draftInput = useRef<HTMLInputElement>(null);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const chooseDraft = () => draftInput.current?.click();
  const close = () => {
    if (busy) return;
    setOpen(false);
    setError(null);
  };
  const back = () => {
    if (session) close();
    else {
      setError(null);
      setForm({ ...form, review: null });
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        size="xl"
        className="max-w-[40rem]"
        showCloseButton
        initialFocus={messageInput}
        onKeyDown={(event) => {
          if (
            !event.defaultPrevented &&
            (event.metaKey || event.ctrlKey) &&
            event.key === "Enter" &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            continueReport();
          }
        }}
      >
        <DialogHeader>
          <div className="flex items-center justify-between pr-7">
            <DialogTitle>Send feedback</DialogTitle>
            {review ? (
              <ReviewMenu actions={actions} session={!!session} onImport={chooseDraft} />
            ) : null}
          </div>
          <DialogDescription>
            {!review
              ? "Share a bug or an idea. You’ll review it before sending."
              : SUPPORT_TYPES[report.kind] +
                " · " +
                SUPPORT_PLATFORMS[report.platform] +
                ". Review before continuing to GitHub."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-6 pb-1">
          {review ? (
            <ReviewReport
              form={form}
              onChange={setForm}
              actions={actions}
              inputRef={messageInput}
            />
          ) : (
            <DescribeReport
              form={form}
              onChange={setForm}
              details={details}
              busy={!!busy}
              onDownload={actions.saveDiagnostics}
              inputRef={messageInput}
            />
          )}
          <input
            ref={draftInput}
            type="file"
            accept=".md,.markdown,text/markdown,text/plain"
            disabled={!!busy}
            aria-label="Choose agent draft"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              actions.importDraft(file);
            }}
          />
          <input
            ref={imageInput}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            disabled={!!busy}
            aria-label="Choose screenshot"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              actions.attach(file);
            }}
          />
          {screenshot ? (
            <ScreenshotPreview
              file={screenshot}
              busy={!!busy}
              onRemove={review ? undefined : () => actions.attach(null)}
            />
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter className="sm:justify-between">
          {!review ? (
            <Button
              variant="ghost-muted"
              disabled={!!busy}
              onClick={() => imageInput.current?.click()}
            >
              <ImagePlusIcon />
              {screenshot ? "Change screenshot" : "Attach screenshot"}
            </Button>
          ) : (
            <Button variant="ghost-muted" disabled={!!busy} onClick={back}>
              {session ? "Close" : "Back"}
            </Button>
          )}
          <div className="flex justify-end">
            <Button
              variant="primary"
              className="rounded-r-none"
              disabled={!ready}
              onClick={continueReport}
            >
              {busy === "launch"
                ? "Opening agent…"
                : busy === "github"
                  ? "Opening GitHub…"
                  : !review
                    ? "Review feedback"
                    : review.kind === "findings"
                      ? "Done"
                      : "Continue on GitHub"}
            </Button>
            <ReportMenu form={form} details={details} actions={actions} onImport={chooseDraft} />
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
