import { Button } from "@otter/ui/components/button";
import type { ReactNode } from "react";
import type { Category, LayerPatch } from "../../shared/api";
import { categoryLabel, longDay } from "../../shared/filters";
import { openDialog } from "../dialog-state";
import { accountingApi, type EntryDetail, type Workspace } from "../../shared/api";
import { useChange } from "../actions";
import { Section } from "./fields";

export function EntryFacts({
  workspace,
  entry,
  categories,
  onGone,
}: {
  workspace: Workspace;
  entry: EntryDetail;
  categories: Category[];
  onGone: () => void;
}) {
  const manual = entry.source === "manual";
  const writable = workspace.role !== "viewer";
  const change = useChange(workspace.id);
  return (
    <>
      <Section title={manual ? "Entered by hand" : "From the bank"}>
        <Fact label="Description">{entry.description}</Fact>
        <Fact label="Counterparty">{entry.counterparty}</Fact>
        <Fact label="Their account">{entry.counterpartyAccount}</Fact>
        <Fact label="Reference">{entry.reference}</Fact>
        <Fact label="Value date">
          {entry.valueOn && entry.valueOn !== entry.bookedOn ? longDay(entry.valueOn) : null}
        </Fact>
        <Fact label="Statement">{entry.importName}</Fact>
        {manual && writable ? (
          <div className="flex gap-1.5 pt-1">
            <Button size="sm" onClick={() => openDialog({ type: "entry", workspace, entry })}>
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost-destructive"
              onClick={() =>
                void change(
                  () => accountingApi.removeEntry(workspace.id, entry.id),
                  "Entry deleted",
                ).then((done) => done && onGone())
              }
            >
              Delete
            </Button>
          </div>
        ) : null}
      </Section>

      {entry.raw ? (
        <Section title="The statement's row">
          {Object.entries(entry.raw)
            .filter(([, value]) => value !== "")
            .map(([key, value]) => (
              <Fact key={key} label={key}>
                {value}
              </Fact>
            ))}
        </Section>
      ) : null}

      {entry.history.length ? (
        <Section title="History">
          {entry.history.map((step) => (
            <div key={step.seq} className="flex flex-col text-body">
              <span className="text-foreground">{describe(step, categories)}</span>
              <span className="text-xs text-muted-foreground">
                {step.actor.name} ·{" "}
                {new Date(step.at).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </span>
            </div>
          ))}
        </Section>
      ) : null}
    </>
  );
}

/** One step of an entry's history, in words. */
function describe(step: EntryDetail["history"][number], categories: Category[]): string {
  const undo = step.undoes ? " (undo)" : "";
  if (step.kind === "line")
    return `${step.before === null ? "Added" : step.after === null ? "Deleted" : "Edited"}${undo}`;
  const after = (step.after ?? {}) as LayerPatch & { pairedWith?: string | null };
  const parts: string[] = [];
  if ("pairedWith" in after) parts.push(after.pairedWith ? "paired as a transfer" : "unpaired");
  if ("proofIds" in after) parts.push(after.proofIds?.length ? "proof attached" : "proof detached");
  else if ("proofMark" in after)
    parts.push(
      after.proofMark === "missing"
        ? "proof marked missing"
        : after.proofMark === "not_required"
          ? "marked as needing no proof"
          : "proof mark cleared",
    );
  if (after.splits?.length) parts.push(`split in ${after.splits.length}`);
  else if ("categoryId" in after)
    parts.push(
      after.categoryId
        ? `category: ${categoryLabel(categories, after.categoryId) ?? "one since removed"}`
        : "category cleared",
    );
  if ("tabId" in after) parts.push(after.tabId ? "marked as owed" : "no longer owed");
  if ("merchant" in after)
    parts.push(after.merchant ? `merchant: ${after.merchant}` : "merchant cleared");
  if ("note" in after) parts.push(after.note ? "note changed" : "note cleared");
  if ("tags" in after)
    parts.push(after.tags?.length ? `tags: ${after.tags.join(", ")}` : "tags cleared");
  const text = parts.join(", ") || "edited";
  return `${text[0]!.toUpperCase()}${text.slice(1)}${undo}`;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <div className="flex gap-3 text-body">
      <span className="w-28 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-words text-foreground select-text">{children}</span>
    </div>
  );
}
