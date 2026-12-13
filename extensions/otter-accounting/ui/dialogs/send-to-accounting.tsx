import { mailApi, useOpenWorkspace, type MessageTarget } from "@otter/otter-web/extension-kit";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { toast } from "@otter/ui/components/toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { accountingApi } from "../../shared/api";
import {
  captureAccountingSession,
  useAccountingStatus,
  useRefresh,
  useWorkspaces,
} from "../../shared/hooks";
import { useDialogActions } from "../actions";

const EMAIL = "__email__";

export function SendToAccounting({ email }: { email: MessageTarget }) {
  const client = useQueryClient();
  const { close, current, pending, submit } = useDialogActions();
  const status = useAccountingStatus();
  const connected = status.data?.connected === true;
  const workspaceQuery = useWorkspaces(connected);
  const workspaces = connected
    ? (workspaceQuery.data ?? []).filter((w) => w.role !== "viewer")
    : [];
  const message = useQuery({
    queryKey: ["otter-accounting", "message", email.accountId, email.messageId],
    enabled: connected,
    queryFn: () => mailApi.getMessage(email.accountId, email.messageId),
  });
  const files = (message.data?.attachments ?? []).filter((a) => !a.contentId);
  const [choice, setChoice] = useState<string | null>(null);
  const picked = choice ?? files[0]?.id ?? EMAIL;
  const [where, setWhere] = useState<string | null>(null);
  const workspace =
    where === null
      ? (workspaces.find((w) => w.kind === "personal") ?? workspaces[0])
      : workspaces.find((w) => w.id === where);
  const available = picked === EMAIL || files.some((file) => file.id === picked);
  const openWorkspace = useOpenWorkspace();
  const refresh = useRefresh();
  const send = () =>
    submit(async () => {
      if (!workspace || !available) return;
      const session = captureAccountingSession(client);
      const kept = await accountingApi.proofFromMessage(workspace.id, {
        accountId: email.accountId,
        messageId: email.messageId,
        ...(picked === EMAIL ? {} : { attachmentId: picked }),
      });
      if (!current() || !session()) return;
      void refresh(workspace.id);
      toast.success(
        kept.batch
          ? `Sent “${kept.data.name}” to Accounting`
          : `Accounting already has “${kept.data.name}”`,
        {
          action: {
            label: "Open",
            onClick: () => {
              if (session()) openWorkspace("accounting", { location: workspace.id });
            },
          },
        },
      );
    });
  return (
    <Dialog
      open
      title="Send to Accounting"
      description="Keeps it as proof in the workspace you choose, with a way back to this email. It waits there until you put it on an entry."
      onOpenChange={(open) => !open && close()}
      confirmLabel={pending ? "Sending…" : "Send"}
      confirmDisabled={!connected || !workspace || !message.data || !available || pending}
      onConfirm={send}
    >
      {status.data && !connected ? (
        <p className="text-sm text-muted-foreground">Sign in to Otter to use Accounting.</p>
      ) : (
        <div className="flex flex-col gap-4">
          <Field label="What to send">
            <Select
              value={picked}
              items={[
                ...files.map((f) => ({ value: f.id, label: f.filename })),
                { value: EMAIL, label: "The email itself" },
              ]}
              onValueChange={setChoice}
            >
              <SelectTrigger aria-label="What to send">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {files.map((f) => (
                  <SelectItem key={f.id} value={f.id}>
                    {f.filename}
                  </SelectItem>
                ))}
                <SelectItem value={EMAIL}>The email itself</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {workspaces.length > 1 || (where !== null && !workspace) ? (
            <Field label="Workspace">
              <Select
                value={workspace?.id ?? null}
                items={workspaces.map((w) => ({ value: w.id, label: w.name }))}
                onValueChange={setWhere}
              >
                <SelectTrigger aria-label="Workspace">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {workspaces.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
