import { useEffect, useState } from "react";
import { LinkIcon } from "lucide-react";
import type { ShareRole } from "@otter/contracts/drive";
import {
  EMPTY_RECIPIENTS,
  pendingInvitation,
  recipientNames,
  shareDetails,
} from "@otter/shared/drive-sharing";
import { Button } from "@/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { toast } from "@/ui/toast";
import { copy } from "../clipboard";
import { folderLink } from "../folders";
import { PeopleInput } from "./people-input";
import { RoleMenu, ShareAccess } from "./share-access";
import { useSharing, type ShareTarget } from "./use-sharing";

export type { ShareTarget } from "./use-sharing";

const SHARE_EVENT = "otterdrive:share";

export function requestShare(target: ShareTarget) {
  window.dispatchEvent(new CustomEvent(SHARE_EVENT, { detail: target }));
}

export function ShareDialogHost() {
  const [target, setTarget] = useState<ShareTarget | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = (event: Event) => {
      setTarget((event as CustomEvent<ShareTarget>).detail);
      setOpen(true);
    };
    window.addEventListener(SHARE_EVENT, show);
    return () => window.removeEventListener(SHARE_EVENT, show);
  }, []);
  return (
    <Dialog open={open && target !== null} onOpenChange={setOpen}>
      {target ? (
        <ShareDialogContent
          key={`${target.type}:${target.id}`}
          target={target}
          onDone={() => setOpen(false)}
        />
      ) : null}
    </Dialog>
  );
}

function ShareDialogContent({ target, onDone }: { target: ShareTarget; onDone: () => void }) {
  const { data, error, busy, userId, invite, setPersonRole, setLink } = useSharing(target, onDone);
  const { isDrive, isMyDrive, title, description } = shareDetails(target, data);
  const [recipients, setRecipients] = useState(EMPTY_RECIPIENTS);
  const [role, setRole] = useState<ShareRole>("editor");
  const [notify, setNotify] = useState(true);
  const [message, setMessage] = useState("");
  const invitation = pendingInvitation(recipients, role, notify, message);

  function copyLink() {
    return copy(
      data?.link?.url ?? (target.type === "artifact" ? target.url : folderLink(target)),
      "Link copied",
    );
  }

  async function share() {
    if (!invitation || !data) return;
    const result = await invite(invitation);
    if (!result) return;
    setRecipients(EMPTY_RECIPIENTS);
    setMessage("");
    const names = recipientNames(invitation.emails);
    if (isDrive) toast.success(`Added ${names} to ${data.resource.name}`);
    else if (result.notified) toast.success(`Shared with ${names}`);
    else
      toast.success(`Shared with ${names}`, {
        description: notify
          ? "They weren’t emailed, so send them the link."
          : "Send them the link to open it.",
        action: { label: "Copy link", onClick: () => void copyLink() },
      });
  }

  return (
    <DialogContent size="large" className="max-h-[min(85vh,44rem)]">
      <DialogHeader className="pb-3">
        <DialogTitle className="truncate pe-6">{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>

      <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-6 pb-1">
        {data?.canShare ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-start gap-2">
              <PeopleInput
                value={recipients}
                onChange={setRecipients}
                sharing={data}
                disabled={busy}
                onSubmit={() => void share()}
              />
              <RoleMenu
                value={role}
                onChange={(next) => next && setRole(next)}
                disabled={busy}
                className="h-9"
              />
            </div>
            {invitation && !isDrive ? (
              <div className="flex flex-col gap-2 animate-[dialog-fade-in_140ms_ease-out]">
                <label className="flex w-fit items-center gap-2 text-[13px] text-foreground select-none">
                  <input
                    type="checkbox"
                    checked={notify}
                    onChange={(event) => setNotify(event.target.checked)}
                    className="size-3.5 accent-(--color-primary)"
                  />
                  Notify people
                </label>
                {notify ? (
                  <textarea
                    value={message}
                    onChange={(event) => setMessage(event.target.value)}
                    placeholder="Message"
                    rows={2}
                    maxLength={1000}
                    aria-label="Message"
                    className="w-full resize-none rounded-lg border border-border/70 bg-surface-raised/60 px-2.75 py-2 text-sm text-foreground outline-none placeholder:text-placeholder focus-visible:border-focus-ring/60 focus-visible:bg-canvas focus-visible:ring-[3px] focus-visible:ring-focus-ring/16"
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <ShareAccess
          data={data}
          error={error}
          userId={userId}
          busy={busy}
          onPersonChange={setPersonRole}
          onLinkChange={setLink}
        />
      </div>

      <DialogFooter className="flex-row items-center justify-between gap-2 sm:justify-between">
        <Button variant="outline" disabled={!data || isMyDrive} onClick={() => void copyLink()}>
          <LinkIcon className="size-4" /> Copy link
        </Button>
        {invitation ? (
          <div className="flex gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setRecipients(EMPTY_RECIPIENTS)}>
              Cancel
            </Button>
            <Button variant="accent" disabled={busy} onClick={() => void share()}>
              {isDrive ? "Add" : notify ? "Send" : "Share"}
            </Button>
          </div>
        ) : (
          <Button variant="accent" onClick={onDone}>
            Done
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}
