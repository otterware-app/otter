import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { toast } from "@otter/ui/components/toast";
import { useState } from "react";
import {
  accountingApi,
  type Entry,
  type Proof,
  type ProofSays,
  type Workspace,
} from "../../shared/api";
import { shortDay } from "../../shared/filters";
import { errorText, useProofs, useProofMatches, useOverview } from "../../shared/hooks";
import { editableMoney, formatMoney, parseMoney } from "../../shared/money";
import { useChange, useDialogActions } from "../actions";

/** The proofs that are on no entry yet: sent from mail, or added without one. */
const saysText = (says: ProofSays) =>
  [
    formatMoney(says.amountMinor, says.currency),
    says.issuedOn && shortDay(says.issuedOn),
    says.merchant,
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * Proof that waits for its entry. One that has been read (by the user here, or by their agent)
 * is shown the entry it looks to be for; matching puts it there.
 */
export function ProofsDialog({ workspace }: { workspace: Workspace }) {
  const proofs = useProofs(workspace.id, true);
  const matches = useProofMatches(workspace.id).data ?? [];
  const accounts = useOverview(workspace.id).data?.accounts ?? [];
  const { pending, close, save } = useDialogActions(workspace.id);
  const writable = workspace.role !== "viewer";
  const match = (pairs: [string, string][]) =>
    save(
      () => accountingApi.matchProofs(workspace.id, pairs),
      ({ data }) => (data.matched === 1 ? "Matched a receipt" : `Matched ${data.matched} receipts`),
    );
  return (
    <Dialog
      open
      size="large"
      title="Receipts to match"
      description="Proof that isn't on an entry yet. Once a receipt's total is known, Otter finds the entry it's for; your agent can read them for you."
      onOpenChange={(open) => !open && close()}
      {...(writable
        ? {
            confirmLabel: matches.length > 1 ? `Match all ${matches.length}` : "Match",
            confirmDisabled: pending || !matches.length,
            onConfirm: () => match(matches.map((m) => [m.proof.id, m.entry.id])),
          }
        : {})}
    >
      <div className="flex max-h-[26rem] flex-col overflow-y-auto">
        {proofs.data?.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nothing is waiting.</p>
        ) : null}
        {proofs.error ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {errorText(proofs.error)}
          </p>
        ) : null}
        {(proofs.data ?? []).map((proof) => {
          const entry = matches.find((m) => m.proof.id === proof.id)?.entry;
          return (
            <WaitingProof
              key={proof.id}
              workspace={workspace}
              proof={proof}
              entry={entry}
              account={accounts.find((a) => a.id === entry?.accountId)?.name}
              onMatch={() => entry && void match([[proof.id, entry.id]]).catch(() => {})}
            />
          );
        })}
      </div>
    </Dialog>
  );
}

function WaitingProof({
  workspace,
  proof,
  entry,
  account,
  onMatch,
}: {
  workspace: Workspace;
  proof: Proof;
  entry: Entry | undefined;
  account: string | undefined;
  onMatch: () => void;
}) {
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const currency = proof.says?.currency ?? workspace.currency;
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState("");
  const [merchant, setMerchant] = useState("");
  const minor = parseMoney(amount, currency);
  const edit = () => {
    setAmount(proof.says ? editableMoney(proof.says.amountMinor, currency) : "");
    setDay(proof.says?.issuedOn ?? "");
    setMerchant(proof.says?.merchant ?? "");
    setEditing(true);
  };
  const save = async () => {
    if (minor === null || minor === 0) return;
    const done = await change(() =>
      accountingApi.describeProof(workspace.id, proof.id, {
        amountMinor: Math.abs(minor),
        currency,
        issuedOn: day || null,
        merchant: merchant.trim() || null,
      }),
    );
    if (done) setEditing(false);
  };
  return (
    <div className="flex flex-col gap-1.5 border-b border-border/40 py-2 last:border-b-0">
      <div className="flex min-h-8 items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm text-foreground">{proof.name}</span>
          <span className="truncate text-xs text-muted-foreground">
            {proof.says
              ? `${saysText(proof.says)} · `
              : proof.origin?.subject
                ? `From “${proof.origin.subject}” · `
                : ""}
            Added {shortDay(proof.addedAt.slice(0, 10))}
          </span>
        </div>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() =>
            void accountingApi
              .openProof(workspace.id, proof.id, proof.name)
              .catch((error) => toast.error(errorText(error)))
          }
        >
          Open
        </Button>
        {writable && !editing ? (
          <Button size="xs" variant="ghost-muted" onClick={edit}>
            {proof.says ? "Edit" : "What it says…"}
          </Button>
        ) : null}
        {writable ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() =>
              void change(
                () => accountingApi.removeProof(workspace.id, proof.id),
                `Removed ${proof.name}`,
              )
            }
          >
            Remove
          </Button>
        ) : null}
      </div>
      {editing ? (
        <form
          className="flex flex-col gap-2 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="flex items-end gap-2">
            <Field label="Total" className="w-28">
              <Input
                autoFocus
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                className="text-right tabular-nums"
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
            <Field label="Dated" className="w-40">
              <Input
                type="date"
                value={day}
                max="9999-12-31"
                onChange={(e) => setDay(e.target.value)}
              />
            </Field>
            <Field label="From" className="min-w-0 flex-1">
              <Input
                value={merchant}
                maxLength={200}
                placeholder="Who issued it"
                onChange={(e) => setMerchant(e.target.value)}
              />
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost-muted" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={minor === null || minor === 0}>
              Save
            </Button>
          </div>
        </form>
      ) : entry ? (
        <div className="flex min-h-8 items-center gap-3 rounded-xl bg-muted/50 py-1 pr-1 pl-3">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            Looks like {shortDay(entry.bookedOn)} · {entry.merchant ?? entry.description}
            {account ? ` · ${account}` : ""}
          </span>
          <span className="text-xs text-foreground tabular-nums">
            {formatMoney(entry.amountMinor, entry.currency)}
          </span>
          {writable ? (
            <Button size="xs" onClick={onMatch}>
              Match
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
