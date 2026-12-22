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

type StatementImport = ReturnType<typeof useStatementImport>;

const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

function confirmLabel({ pending, preview }: StatementImport) {
  if (pending) return "Importing…";
  if (!preview) return "Import";
  return preview.new ? `Import ${plural(preview.new, "entry", "entries")}` : "Nothing new";
}

function whatIsNew(preview: ImportPreview, skipped: { row: number; reason: string }[]) {
  const [firstSkipped] = skipped;
  return [
    `${preview.new.toLocaleString()} new`,
    preview.duplicates
      ? `${preview.duplicates.toLocaleString()} already in the ledger, left out`
      : null,
    firstSkipped
      ? `${skipped.length} unreadable (row ${firstSkipped.row + 1}: ${firstSkipped.reason})`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function importStatus({ account, tooMany, lines, checking, preview, mapped }: StatementImport) {
  if (!account) return "Choose the account these lines belong to.";
  if (tooMany)
    return `That's ${lines.length.toLocaleString()} lines: import at most ${MAX_LINES.toLocaleString()} at a time.`;
  if (!lines.length) return "No line could be read with these columns.";
  if (checking) return checking;
  return preview ? whatIsNew(preview, mapped?.skipped ?? []) : "Checking against the ledger…";
}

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
  const statement = useStatementImport(workspace.id, accountId, file);
  const { read, open, account, preview, pending, tooMany } = statement;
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
      onOpenChange={(next) => !next && statement.close()}
      confirmLabel={confirmLabel(statement)}
      confirmDisabled={!read || !account || !preview?.new || pending || tooMany}
      onConfirm={statement.run}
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
        <ReadStatement statement={statement} read={read} currency={workspace.currency} />
      ) : (
        <button
          type="button"
          disabled={statement.reading}
          onClick={() => input.current?.click()}
          onDragOver={(e: DragEvent) => {
            e.preventDefault();
            setOver(!statement.reading);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e: DragEvent) => {
            e.preventDefault();
            setOver(false);
            void open(e.dataTransfer.files[0]);
          }}
          className={cn(
            "flex h-44 w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
            over ? "border-focus-ring bg-row-highlight" : "hover:bg-accent-surface",
          )}
        >
          <FileSpreadsheetIcon className="size-6" />
          {statement.reading ? "Reading…" : "Drop a statement here, or choose a file"}
        </button>
      )}
    </Dialog>
  );
}

function ReadStatement({
  statement,
  read,
  currency,
}: {
  statement: StatementImport;
  read: NonNullable<StatementImport["read"]>;
  currency: string;
}) {
  const { account, accounts, parts, mapping } = statement;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Into">
          <Select
            value={account?.id ?? null}
            items={accounts.map((a) => ({ value: a.id, label: a.name }))}
            onValueChange={statement.setChosen}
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
          <PartSelect
            label={read.kind === "coda" ? "Statement" : "Sheet"}
            parts={parts}
            part={statement.part}
            onChange={statement.setPart}
          />
        ) : null}
      </div>

      {mapping && (
        <StatementColumns
          mapping={mapping}
          names={statement.names}
          setMapping={statement.setMapping}
        />
      )}
      <LinesPreview
        lines={statement.lines}
        statuses={statement.preview?.lines}
        currency={account?.currency ?? currency}
      />

      <p className="text-body text-muted-foreground">{importStatus(statement)}</p>
    </div>
  );
}

function PartSelect({
  label,
  parts,
  part,
  onChange,
}: {
  label: string;
  parts: string[];
  part: number;
  onChange: (part: number) => void;
}) {
  return (
    <Field label={label}>
      <Select
        value={String(part)}
        items={parts.map((name, i) => ({ value: String(i), label: name }))}
        onValueChange={(next) => next !== null && onChange(Number(next))}
      >
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {parts.map((name, i) => (
            // oxlint-disable-next-line react/no-array-index-key -- a file's sheets, in its order.
            <SelectItem key={i} value={String(i)}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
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
    <div className="overflow-hidden rounded-xl border border-border/60">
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
