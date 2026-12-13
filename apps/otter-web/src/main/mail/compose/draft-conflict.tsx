import { useState } from "react";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import type { DraftRemoteState } from "@otter/client/mail/use-draft-autosave";
import { normalizeAddressList } from "@otter/client/mail/address";
import { diffText } from "@otter/client/mail/text-diff";
import { htmlToText } from "../text";
import type { MessageDetail } from "@otter/client/mail/types";

type DraftVersionText = { to: string; cc?: string; bcc?: string; subject: string; body: string };

const BANNER_ACTION = "font-medium hover:bg-warning/15";
const BANNER_CHOICE = "bg-warning/20 font-medium hover:bg-warning/30";

export function DraftRemoteBanner({
  remote,
  mine,
  onTakeTheirs,
  onKeepMine,
  onSaveAsNew,
}: {
  remote: DraftRemoteState | null;
  mine: DraftVersionText;
  onTakeTheirs: () => void;
  onKeepMine: () => void;
  onSaveAsNew: () => void;
}) {
  const [showDiff, setShowDiff] = useState(true);
  if (!remote) return null;
  return (
    <div className="border-b border-warning/30 bg-warning/10">
      <div role="status" className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
        <span className="min-w-0 flex-1 text-warning-foreground">
          {remote.kind !== "gone"
            ? "This draft was changed elsewhere while you were editing."
            : "This draft was sent or deleted elsewhere."}
        </span>
        {remote.kind === "unavailable" ? (
          <Button size="xs" variant="ghost" onClick={onTakeTheirs} className={BANNER_ACTION}>
            Retry loading draft
          </Button>
        ) : remote.kind === "conflict" ? (
          <>
            <Button
              variant="ghost-muted"
              size="xs"
              onClick={() => setShowDiff((v) => !v)}
              className={BANNER_ACTION}
            >
              {showDiff ? "Hide changes" : "Show changes"}
            </Button>
            <Button variant="ghost" size="xs" onClick={onTakeTheirs} className={BANNER_ACTION}>
              Use their version
            </Button>
            <Button variant="ghost" size="xs" onClick={onKeepMine} className={BANNER_CHOICE}>
              Keep mine
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="xs" onClick={onSaveAsNew} className={BANNER_CHOICE}>
            Keep as a new draft
          </Button>
        )}
      </div>
      {remote.kind === "conflict" && showDiff ? (
        <DraftDiff theirs={remote.detail} mine={mine} />
      ) : null}
    </div>
  );
}

const ADDED = "rounded-sm bg-success/15 text-success-foreground";
const REMOVED = "rounded-sm bg-destructive/15 text-destructive-foreground line-through";

/* oxlint-disable react/no-array-index-key -- Stateless spans represent an ordered diff snapshot. */
function DraftDiff({ theirs, mine }: { theirs: MessageDetail; mine: DraftVersionText }) {
  const theirBody = theirs.bodyText ?? (theirs.bodyHtml ? htmlToText(theirs.bodyHtml) : "");
  const fields = [
    { label: "Subject", theirs: theirs.subject ?? "", mine: mine.subject },
    {
      label: "To",
      theirs: normalizeAddressList(theirs.to ?? ""),
      mine: normalizeAddressList(mine.to),
    },
    {
      label: "Cc",
      theirs: normalizeAddressList(theirs.cc ?? ""),
      mine: normalizeAddressList(mine.cc ?? ""),
    },
    {
      label: "Bcc",
      theirs: normalizeAddressList(theirs.bcc ?? ""),
      mine: normalizeAddressList(mine.bcc ?? ""),
    },
  ].filter((f) => f.theirs.trim() !== f.mine.trim());
  const parts = diffText(theirBody.trim(), mine.body.trim());
  const changed = parts.some((p) => p.kind !== "same");
  return (
    <div className="te-scroll max-h-56 space-y-2 overflow-y-auto border-t border-warning/20 bg-canvas/60 px-4 py-3 text-xs leading-relaxed">
      <div className="flex items-center gap-3 text-2xs text-muted-foreground">
        <span>Keeping yours would change their version:</span>
        <span className={cn(ADDED, "px-1")}>your text</span>
        <span className={cn(REMOVED, "px-1")}>their text</span>
      </div>
      {fields.map((f) => (
        <div key={f.label} className="flex gap-2">
          <span className="w-14 shrink-0 text-muted-foreground">{f.label}</span>
          <span className="min-w-0">
            {f.theirs ? <span className={REMOVED}>{f.theirs}</span> : null}{" "}
            {f.mine ? <span className={ADDED}>{f.mine}</span> : null}
          </span>
        </div>
      ))}
      <p className="whitespace-pre-wrap text-foreground/90">
        {changed
          ? parts.map((part, i) =>
              part.kind === "same" ? (
                <span key={i}>{part.text}</span>
              ) : part.kind === "added" ? (
                <span key={i} className={ADDED}>
                  {part.text}
                </span>
              ) : (
                <span key={i} className={cn(REMOVED, "mr-0.5")}>
                  {part.text}
                </span>
              ),
            )
          : "The message text is the same."}
      </p>
    </div>
  );
}
/* oxlint-enable react/no-array-index-key */
