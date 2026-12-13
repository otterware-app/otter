import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { cn } from "@otter/ui/lib/utils";
import { FileSpreadsheetIcon } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import type { ImportLine, ImportPreview, Workspace } from "../../shared/api";
import { shortDay } from "../../shared/filters";
import { formatMoney } from "../../shared/money";
import { StatementColumns } from "./statement-columns";
import { MAX_LINES } from "./statement-file";
import { useStatementImport } from "./use-statement-import";

export function ImportDialog({
  workspace,
  accountId,
  file,
}: {
  workspace: Workspace;
  accountId?: string;
  file?: File;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const {
    read,
    reading,
    open,
    accounts,
    account,
    setChosen,
    part,
    setPart,
    parts,
    names,
    mapping,
    setMapping,
    lines,
    mapped,
    preview,
    checking,
    tooMany,
    run,
    pending,
    close,
  } = useStatementImport(workspace.id, accountId, file);
  return (
    <Dialog
      open
      size="xl"
      title="Import statement"
      description={
        read
          ? undefined
          : "A statement exported from your bank: CSV, Excel or CODA. It's read on this device; only its lines are sent to Accounting."
      }
      onOpenChange={(next) => !next && close()}
      confirmLabel={
        pending
          ? "Importing…"
          : preview
            ? preview.new
              ? `Import ${preview.new.toLocaleString()} ${preview.new === 1 ? "entry" : "entries"}`
              : "Nothing new"
            : "Import"
      }
      confirmDisabled={!read || !account || !preview?.new || pending || tooMany}
      onConfirm={run}
      secondaryAction={read ? { label: "Choose another file", onClick: () => open() } : undefined}
    >
      <input
        ref={input}
        type="file"
        accept=".csv,.txt,.tsv,.xls,.xlsx,.cod,.coda,.cd2"
        className="hidden"
        onChange={(e) => {
          void open(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {read ? (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Into">
              <Select
                value={account?.id ?? null}
                items={accounts.map((a) => ({ value: a.id, label: a.name }))}
                onValueChange={setChosen}
              >
                <SelectTrigger aria-label="Account">
                  <SelectValue placeholder="Choose an account" />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {parts.length > 1 ? (
              <Field label={read.kind === "coda" ? "Statement" : "Sheet"}>
                <Select
                  value={String(part)}
                  items={parts.map((label, i) => ({ value: String(i), label }))}
                  onValueChange={(next) => next !== null && setPart(Number(next))}
                >
                  <SelectTrigger aria-label={read.kind === "coda" ? "Statement" : "Sheet"}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {parts.map((label, i) => (
                      // oxlint-disable-next-line react/no-array-index-key -- a file's sheets, in its order.
                      <SelectItem key={i} value={String(i)}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}
          </div>

          {mapping && <StatementColumns mapping={mapping} names={names} setMapping={setMapping} />}
          <LinesPreview
            lines={lines}
            statuses={preview?.lines}
            currency={account?.currency ?? workspace.currency}
          />

          <p className="text-body text-muted-foreground">
            {!account
              ? "Choose the account these lines belong to."
              : tooMany
                ? `That's ${lines.length.toLocaleString()} lines: import at most ${MAX_LINES.toLocaleString()} at a time.`
                : !lines.length
                  ? "No line could be read with these columns."
                  : checking
                    ? checking
                    : preview
                      ? [
                          `${preview.new.toLocaleString()} new`,
                          preview.duplicates
                            ? `${preview.duplicates.toLocaleString()} already in the ledger, left out`
                            : null,
                          mapped?.skipped.length
                            ? `${mapped.skipped.length} unreadable (row ${mapped.skipped[0]!.row + 1}: ${mapped.skipped[0]!.reason})`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : "Checking against the ledger…"}
          </p>
        </div>
      ) : (
        <button
          type="button"
          disabled={reading}
          onClick={() => input.current?.click()}
          onDragOver={(e: DragEvent) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e: DragEvent) => {
            e.preventDefault();
            setOver(false);
            void open(e.dataTransfer.files[0]);
          }}
          className={cn(
            "flex h-44 w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border text-sm text-muted-foreground outline-none hover:bg-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-focus-ring",
            over && "border-focus-ring bg-foreground/[0.04]",
          )}
        >
          <FileSpreadsheetIcon className="size-6" />
          {reading ? "Reading…" : "Drop a statement here, or choose a file"}
        </button>
      )}
    </Dialog>
  );
}

function LinesPreview({
  lines,
  statuses,
  currency,
}: {
  lines: ImportLine[];
  statuses: ImportPreview["lines"] | undefined;
  currency: string;
}) {
  if (!lines.length) return null;
  const shown = lines.slice(0, 6);
  return (
    <div className="overflow-hidden rounded-lg border border-border/60">
      {shown.map((line, i) => {
        const duplicate = statuses?.[i] === "duplicate";
        return (
          <div
            // oxlint-disable-next-line react/no-array-index-key -- a file's lines, in its order.
            key={i}
            className={cn(
              "grid h-8 grid-cols-[5rem_minmax(0,1fr)_7.5rem_7rem] items-center gap-3 border-b border-border/40 px-3 text-body last:border-b-0",
              duplicate && "text-muted-foreground",
            )}
          >
            <span className="text-muted-foreground tabular-nums">{shortDay(line.bookedOn)}</span>
            <span className="truncate">{line.counterparty ?? line.description}</span>
            <span className="truncate text-xs text-muted-foreground">
              {duplicate ? "Already in the ledger" : ""}
            </span>
            <span className="text-right tabular-nums">
              {formatMoney(line.amountMinor, currency, true)}
            </span>
          </div>
        );
      })}
      {lines.length > shown.length ? (
        <div className="flex h-7 items-center border-t border-border/40 px-3 text-xs text-muted-foreground">
          and {(lines.length - shown.length).toLocaleString()} more
        </div>
      ) : null}
    </div>
  );
}
