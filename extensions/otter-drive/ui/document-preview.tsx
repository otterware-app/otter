import { Markdown } from "@otter/otter-web/extension-kit";
import { useMemo, useState, type ReactNode } from "react";
import { cn } from "@otter/ui/lib/utils";

import type { DrivePreview } from "../shared/api";
import { parseDelimited } from "../shared/table";
import { ROW_HEIGHT, SheetTabs, useSheetRows } from "./sheet-grid";

export function DocumentPreview({ preview }: { preview: DrivePreview }) {
  if (preview.kind === "frame")
    return (
      <iframe
        title="Document preview"
        src={preview.url}
        // Otter Drive's own sandbox. Same-origin is Drive's content host, apart from the app.
        // oxlint-disable-next-line react/iframe-missing-sandbox -- its origin isn't the app's.
        sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-downloads allow-modals"
        referrerPolicy="no-referrer"
        className="min-h-0 flex-1 rounded-lg border border-border bg-white [color-scheme:light]"
      />
    );
  if (preview.kind === "video")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg bg-black">
        <video
          src={preview.url}
          aria-label="Video"
          controls
          playsInline
          preload="metadata"
          className="size-full object-contain"
        />
      </div>
    );
  if (preview.kind === "image")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-lg border border-border bg-muted/30 p-6">
        <img
          src={preview.url}
          alt=""
          referrerPolicy="no-referrer"
          className="max-h-full max-w-full object-contain"
        />
      </div>
    );
  if (preview.kind === "workbook")
    return <Workbook sheets={preview.sheets} truncated={preview.truncated} />;
  if (preview.kind === "table")
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card">
        <DelimitedTable
          text={preview.text}
          delimiter={preview.delimiter ?? ","}
          footer={preview.truncated ? <Truncated /> : null}
        />
      </div>
    );
  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-card">
      {preview.kind === "markdown" ? (
        <div className="mx-auto max-w-3xl px-8 py-8">
          <Markdown text={preview.text} />
        </div>
      ) : (
        <pre className="px-6 py-5 font-mono text-body leading-relaxed whitespace-pre-wrap text-foreground select-text">
          {preview.text}
        </pre>
      )}
      {preview.truncated ? <Truncated /> : null}
    </div>
  );
}

function Truncated() {
  return (
    <p className="px-6 py-4 text-xs text-muted-foreground">
      Only the beginning is shown here. Open it in Otter Drive for the rest.
    </p>
  );
}

function Workbook({
  sheets,
  truncated,
}: {
  sheets: { name: string; rows: string[][] }[];
  truncated: boolean;
}) {
  const [open, setOpen] = useState(0);
  const sheet = sheets[open] ?? sheets[0];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card">
      <Table key={open} rows={sheet?.rows ?? []} footer={truncated ? <Truncated /> : null} />
      <SheetTabs sheets={sheets} open={open} onChange={setOpen} />
    </div>
  );
}

function DelimitedTable({
  text,
  delimiter,
  footer,
}: {
  text: string;
  delimiter: string;
  footer: ReactNode;
}) {
  const rows = useMemo(() => parseDelimited(text, delimiter), [text, delimiter]);
  return <Table rows={rows} footer={footer} />;
}

function Table({ rows, footer }: { rows: string[][]; footer: ReactNode }) {
  const first = rows[0];
  const { scroller, items, before, after } = useSheetRows(Math.max(0, rows.length - 1));
  const width = useMemo(() => rows.reduce((most, r) => Math.max(most, r.length), 0), [rows]);
  if (!first) return <p className="p-6 text-sm text-muted-foreground">This table is empty.</p>;
  const head = Array.from({ length: width }, (_, i) => first[i] ?? "");
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-auto">
      <table className="w-max min-w-full border-collapse text-body select-text">
        <thead className="sticky top-0 z-10 bg-card">
          <tr>
            <th className="w-10 border-b border-border px-3 py-2" />
            {head.map((h, i) => (
              <th
                // oxlint-disable-next-line react/no-array-index-key -- a table's columns are its positions.
                key={i}
                className="border-b border-l border-border px-3 py-2 text-left font-medium text-foreground"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {before > 0 ? <tr aria-hidden style={{ height: before }} /> : null}
          {items.map(({ index: i }) => (
            <tr key={i} style={{ height: ROW_HEIGHT }} className={cn(i % 2 === 1 && "bg-muted/30")}>
              <td className="px-3 text-right text-xs text-muted-foreground tabular-nums">
                {i + 1}
              </td>
              {head.map((_, j) => (
                <td
                  // oxlint-disable-next-line react/no-array-index-key -- a table's columns are its positions.
                  key={j}
                  className="max-w-80 truncate border-l border-border px-3 whitespace-nowrap text-foreground"
                >
                  {rows[i + 1]![j] ?? ""}
                </td>
              ))}
            </tr>
          ))}
          {after > 0 ? <tr aria-hidden style={{ height: after }} /> : null}
        </tbody>
      </table>
      {footer}
    </div>
  );
}
