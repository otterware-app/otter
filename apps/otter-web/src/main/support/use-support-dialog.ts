import { ipc, listen } from "@otter/client/bridge";
import { useEffect, useRef, useState } from "react";
import { SUPPORT_PLATFORMS } from "@otter/shared/support";
import { features } from "../features";
import { toast } from "@otter/ui/components/toast";
import { useLatest } from "@otter/client/use-latest";
import { investigate, newReport, receivedDraft } from "./report";
import { pollDraft } from "./investigation";

const currentPlatform: keyof typeof SUPPORT_PLATFORMS =
  window.desktopBridge.platform === "web"
    ? "web"
    : window.desktopBridge.platform === "linux"
      ? "linux"
      : "mac";

export type SupportDialog = ReturnType<typeof useSupportDialog>;

export function useSupportDialog() {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(() => newReport(currentPlatform));
  const initial = useRef<typeof form | null>(form);
  const claim = () => {
    initial.current = null;
  };
  const owner = form.review?.investigation;
  const session = owner?.session;
  const showing = useLatest(open);

  useEffect(() => {
    let active = true;
    const show = () => setOpen(true);
    window.addEventListener("otter:report-problem", show);
    const pullRequest = () => {
      void ipc("support:takeRequested")
        .then((requested) => {
          if (active && requested) show();
        })
        .catch(() => {});
    };
    const off = listen("support:open", pullRequest);
    if (features.externalAgent) {
      // The native Help request can be consumed only once, including during Strict Mode's remount.
      queueMicrotask(() => {
        if (!active) return;
        pullRequest();
        void ipc("support:resumeSession")
          .then((saved) => {
            const owner = initial.current;
            if (!active || !saved || !owner) return;
            setForm((current) =>
              current === owner ? investigate(saved, currentPlatform) : current,
            );
          })
          .catch(() => {});
      });
    }
    return () => {
      active = false;
      window.removeEventListener("otter:report-problem", show);
      off();
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    void pollDraft(
      session,
      (result) => setForm((current) => receivedDraft(current, session, result)),
      controller.signal,
    );
    return () => controller.abort();
  }, [session]);

  const adopted = owner?.seen === owner?.base ? owner?.seen : null;
  useEffect(() => {
    if (adopted && !showing.current)
      toast.success("Your agent's findings are ready. Open Send feedback to review them.");
  }, [adopted, showing]);

  return { open, setOpen, form, setForm, currentPlatform, claim };
}
