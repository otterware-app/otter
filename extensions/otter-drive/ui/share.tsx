import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@otter/ui/components/toast";
import { Checkbox } from "@otter/ui/components/checkbox";
import { Dialog } from "@otter/ui/components/dialog";
import { Textarea } from "@otter/ui/components/textarea";
import {
  EMPTY_RECIPIENTS,
  pendingInvitation,
  recipientNames,
  shareDetails,
} from "@otter/shared/drive-sharing";

import {
  driveApi,
  type AccessEntry,
  type ShareRole,
  type ShareTarget,
  type Sharing,
} from "../shared/api";
import { errorText, useRefresh } from "../shared/hooks";
import { copy } from "./clipboard";
import { PeopleInput } from "./people-input";
import { RoleMenu, ShareAccess } from "./share-access";

const BASE = "https://drive.otterware.app";

type Request = ShareTarget & {
  name: string;
  url?: string;
};

const listeners = new Set<(request: Request) => void>();
export function share(request: Request): void {
  for (const listener of listeners) listener(request);
}

export function ShareDialogHost() {
  const [request, setRequest] = useState<Request | null>(null);
  useEffect(() => {
    listeners.add(setRequest);
    return () => void listeners.delete(setRequest);
  }, []);
  return request ? (
    <ShareDialog
      key={`${request.type}:${request.id}`}
      request={request}
      close={() => setRequest(null)}
    />
  ) : null;
}

function ShareDialog({ request, close }: { request: Request; close: () => void }) {
  const qc = useQueryClient();
  const refresh = useRefresh();
  const target: ShareTarget = {
    type: request.type,
    id: request.id,
    ...(request.folderId ? { folderId: request.folderId } : {}),
  };
  const queryKey = ["otter-drive", "sharing", request.type, request.id];
  const sharing = useQuery({
    queryKey,
    queryFn: () => driveApi.sharing(target),
    retry: false,
  });
  const me = useQuery({
    queryKey: ["otter-drive", "me"],
    queryFn: driveApi.me,
    staleTime: Infinity,
  });
  const [recipients, setRecipients] = useState(EMPTY_RECIPIENTS);
  const [role, setRole] = useState<ShareRole>("editor");
  const [notify, setNotify] = useState(true);
  const [message, setMessage] = useState("");
  const invitation = pendingInvitation(recipients, role, notify, message);
  const [busy, setBusy] = useState(false);

  const data = sharing.data;
  const { isDrive, isMyDrive, title, description } = shareDetails(request, data);
  const change = async <T extends { data: Sharing } | null>(
    action: () => Promise<T>,
  ): Promise<T | undefined> => {
    setBusy(true);
    try {
      const result = await action();
      if (result) qc.setQueryData(queryKey, result.data);
      void refresh();
      return result;
    } catch (error) {
      toast.error(errorText(error));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const copyLink = () =>
    copy(
      data?.link?.url ??
        request.url ??
        (request.type === "folder"
          ? `${BASE}/home?folder=${encodeURIComponent(request.id)}`
          : BASE),
      "Link copied",
    );

  const send = async () => {
    if (!invitation || !data) return;
    const result = await change(() => driveApi.sharePeople(target, invitation));
    if (!result) throw new Error("not shared");
    setRecipients(EMPTY_RECIPIENTS);
    setMessage("");
    const names = recipientNames(invitation.emails);
    if (isDrive) toast.success(`Added ${names} to ${data.resource.name}`);
    else if (result.notified) toast.success(`Shared with ${names}`);
    else
      toast.success(`Shared with ${names}`, {
        description: notify
          ? "They weren't emailed, so send them the link."
          : "Send them the link to open it.",
        action: { label: "Copy link", onClick: () => void copyLink() },
      });
  };

  const setPersonRole = async (entry: AccessEntry, next: ShareRole | null) => {
    if (next === entry.role) return;
    const changed = await change(() => driveApi.setShareRole(target, entry.id, next));
    if (changed !== undefined && next === null && entry.userId === me.data?.userId) {
      toast.success(`Removed “${request.name}” from Shared with me`);
      close();
    }
  };

  return (
    <Dialog
      open
      size="large"
      title={title}
      description={description}
      onOpenChange={(open) => !open && !busy && close()}
      confirmLabel={invitation ? (isDrive ? "Add" : notify ? "Send" : "Share") : "Done"}
      confirmDisabled={busy}
      onConfirm={invitation ? send : close}
      secondaryAction={data && !isMyDrive ? { label: "Copy link", onClick: copyLink } : undefined}
    >
      <div className="flex max-h-[min(60vh,32rem)] min-h-0 flex-col gap-5 overflow-y-auto">
        {data?.canShare ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-start gap-2">
              <PeopleInput
                value={recipients}
                onChange={setRecipients}
                sharing={data}
                disabled={busy}
                onSubmit={() => void send().catch(() => {})}
              />
              <RoleMenu value={role} onChange={(next) => next && setRole(next)} disabled={busy} />
            </div>
            {invitation && !isDrive ? (
              <div className="flex flex-col gap-2">
                <label className="flex w-fit items-center gap-2 text-body text-foreground select-none">
                  <Checkbox checked={notify} onCheckedChange={setNotify} />
                  Notify people
                </label>
                {notify ? (
                  <Textarea
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="Message"
                    maxLength={1000}
                    aria-label="Message"
                    className="max-h-32"
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <ShareAccess
          data={data}
          error={sharing.error ? errorText(sharing.error) : null}
          userId={me.data?.userId}
          busy={busy}
          onPersonChange={(entry, next) => void setPersonRole(entry, next)}
          onLinkChange={(next) => void change(() => driveApi.setShareLink(target, next))}
        />
      </div>
    </Dialog>
  );
}
