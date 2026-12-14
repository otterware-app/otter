import { draftStatus } from "../../client/drafts.ts";
import type { ComposeFiles } from "./use-compose-files";
import type { useComposer } from "./use-composer";
import { ComposerFooter } from "./composer-layout";

export function MessageFooter({
  composer,
  attachments,
  accountId,
}: {
  composer: ReturnType<typeof useComposer>;
  attachments: ComposeFiles;
  accountId?: string;
}) {
  const { draft, canSend, send, discard, ready, retry, sending } = composer;
  const status = retry ? (
    <>
      Couldn’t verify the original message.{" "}
      <button
        type="button"
        onClick={retry}
        className="cursor-pointer underline hover:text-foreground"
      >
        Retry
      </button>
    </>
  ) : !ready ? (
    "Checking message…"
  ) : attachments.failed ? (
    <>
      Couldn’t load attachments.{" "}
      <button
        type="button"
        onClick={attachments.retry}
        className="cursor-pointer underline hover:text-foreground"
      >
        Retry
      </button>
    </>
  ) : attachments.files === null ? (
    "Loading attachments…"
  ) : (
    draftStatus(draft)
  );

  return (
    <ComposerFooter
      toolbarRef={composer.setToolbarTarget}
      onAttach={attachments.attach}
      attachDisabled={attachments.disabled}
      onDiscard={discard}
      discardDisabled={!draft.identity.ready || !ready || sending}
      status={status}
      statusTone={draft.saveState === "error" || retry || attachments.failed ? "error" : "muted"}
      accountId={accountId}
      canSend={canSend}
      onSchedule={send}
      onSend={() => void send()}
    />
  );
}
