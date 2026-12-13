import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { cn } from "@otter/ui/lib/utils";
import { accountingApi, type Workspace } from "../../shared/api";
import { shortDay } from "../../shared/filters";
import { errorText, useHistory, useOverview, useTransfers } from "../../shared/hooks";
import { formatMoney } from "../../shared/money";
import { useChange, useDialogActions, useDialogVisit } from "../actions";

export function TransfersDialog({ workspace }: { workspace: Workspace }) {
  const transfers = useTransfers(workspace.id, true);
  const accounts = useOverview(workspace.id).data?.accounts ?? [];
  const { close, pending, save } = useDialogActions(workspace.id);
  const list = transfers.data ?? [];
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? "";
  const pair = (pairs: [string, string][]) =>
    save(
      () => accountingApi.pairTransfers(workspace.id, pairs),
      ({ data }) => (data.paired === 1 ? "Paired a transfer" : `Paired ${data.paired} transfers`),
    );
  return (
    <Dialog
      open
      size="large"
      title="Transfers to pair"
      description="Money that left one of your accounts as the same amount reached another. Paired, it is neither spending nor income."
      onOpenChange={(open) => !open && close()}
      confirmLabel={list.length > 1 ? `Pair all ${list.length}` : "Pair"}
      confirmDisabled={!list.length || pending || workspace.role === "viewer"}
      onConfirm={() => pair(list.map((t) => [t.out.id, t.in.id]))}
    >
      <div className="flex max-h-[24rem] flex-col overflow-y-auto">
        {transfers.data?.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nothing left to pair.</p>
        ) : null}
        {transfers.error ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {errorText(transfers.error)}
          </p>
        ) : null}
        {list.map((t) => (
          <div
            key={t.out.id}
            className="flex min-h-11 items-center gap-3 border-b border-border/40 py-1.5 last:border-b-0"
          >
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm text-foreground">
                {name(t.out.accountId)} → {name(t.in.accountId)}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {shortDay(t.out.bookedOn)}
                {t.in.bookedOn === t.out.bookedOn
                  ? ""
                  : `, arrived ${shortDay(t.in.bookedOn)}`} ·{" "}
                {t.out.description}
              </span>
            </div>
            <span className="text-sm text-foreground tabular-nums">
              {formatMoney(t.in.amountMinor, t.in.currency)}
            </span>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={pending || workspace.role === "viewer"}
              onClick={() => void pair([[t.out.id, t.in.id]]).catch(() => {})}
            >
              Pair
            </Button>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
export function HistoryDialog({ workspace }: { workspace: Workspace }) {
  const history = useHistory(workspace.id, true);
  const { close } = useDialogVisit();
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  return (
    <Dialog
      open
      size="large"
      title="History"
      description="Every change to this workspace, newest first. Undoing one leaves what has changed again since as it is."
      onOpenChange={(open) => !open && close()}
    >
      <div className="flex max-h-[26rem] flex-col overflow-y-auto">
        {history.data?.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nothing has changed yet.</p>
        ) : null}
        {history.error ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {errorText(history.error)}
          </p>
        ) : null}
        {(history.data ?? []).map((batch) => {
          // Taking back an undo does the change again.
          const redo = batch.summary.startsWith("Undid: ");
          return (
            <div
              key={batch.batch}
              className="flex min-h-11 items-center gap-3 border-b border-border/40 py-1.5 last:border-b-0"
            >
              <div className="flex min-w-0 flex-1 flex-col">
                <span
                  className={cn(
                    "truncate text-sm",
                    batch.undone ? "text-muted-foreground line-through" : "text-foreground",
                  )}
                >
                  {batch.summary}
                </span>
                <span className="text-xs text-muted-foreground">
                  {batch.actor.name} ·{" "}
                  {new Date(batch.at).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </span>
              </div>
              {writable && !batch.undone ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  onClick={() =>
                    void change(
                      () => accountingApi.undo(workspace.id, batch.batch),
                      redo ? "Redone" : "Undone",
                    )
                  }
                >
                  {redo ? "Redo" : "Undo"}
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}
