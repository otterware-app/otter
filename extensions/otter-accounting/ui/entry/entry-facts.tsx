import { Button } from "@otter/ui/components/button";
import type { ReactNode } from "react";
import type { Category } from "../../shared/api";
import { longDay } from "../../shared/filters";
import { openDialog } from "../dialog-state";
import { accountingApi, type EntryDetail, type Workspace } from "../../shared/api";
import { useChange } from "../actions";
import { historyStepText } from "./entry-history";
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
              <span className="text-foreground">{historyStepText(step, categories)}</span>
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

function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <div className="flex gap-3 text-body">
      <span className="w-28 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-words text-foreground select-text">{children}</span>
    </div>
  );
}
