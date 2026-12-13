import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { listen } from "@otter/client/bridge";
import { host } from "@otter/client/host";
import { invalidateMailCaches } from "./query-keys.ts";

export const MAY_HAVE_BEEN_SENT = "May have been sent. Check Sent before sending again.";

export function describeWriteError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const message = raw.replace(/^Error invoking remote method '[^']*':\s*/, "");
  if (/unauthorized|oauth|signed out of google/i.test(message)) {
    return "Google sign-in expired for this account. Sign in again in Settings → Accounts.";
  }
  const reason = message.match(/Gmail API error: \d+[^:]*:\s*(.+)$/s)?.[1];
  return `Couldn't save the change: ${reason ?? message}`;
}

/** Surfaces label writes that failed after the backend had already answered
 *  (finished in the background past the IPC budget) and refetches so the
 *  reverted local state shows. Mount once, in the main window. */
export function useWriteFailureToasts(): void {
  const qc = useQueryClient();
  useEffect(() => {
    const offWrite = listen("gmail:write-failed", ({ message }) => {
      host().notice({ tone: "error", title: describeWriteError(new Error(message)) });
      invalidateMailCaches(qc);
    });
    const offSend = listen("gmail:delivery", (outcome) => {
      const { subject } = outcome;
      if (outcome.status === "sent") {
        host().notice({ tone: "success", title: "Sent", body: subject });
      } else if (outcome.status === "uncertain") {
        host().notice({ tone: "warning", title: MAY_HAVE_BEEN_SENT, body: subject, timeout: 0 });
      } else {
        const what = subject ? `“${subject}”` : "your message";
        host().notice({
          tone: "error",
          title: outcome.savedToDrafts
            ? `Couldn't send ${what}. It's back in Drafts`
            : `Couldn't send ${what}`,
          body: outcome.reason,
        });
      }
      invalidateMailCaches(qc);
    });
    const offSchedule = listen("gmail:schedule-failed", () => {
      host().notice({
        tone: "error",
        title: "Scheduled mail needs attention",
        body: "Open Scheduled & snoozed to review or recover it.",
      });
      invalidateMailCaches(qc);
    });
    return () => {
      offWrite();
      offSend();
      offSchedule();
    };
  }, [qc]);
}

export function useExternalMailChanges(): void {
  const qc = useQueryClient();
  useEffect(() => listen("gmail:mail-changed", () => invalidateMailCaches(qc)), [qc]);
}
