import { Markdown } from "@otter/otter-web/extension-kit";
import { PlusIcon } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";
import { Button, IconButton } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";

import { columnName, editCell, type Edit } from "./document-edit";
import { ROW_HEIGHT, SheetTabs, useSheetRows } from "./sheet-grid";

export function Editor({
  value,
  markdown,
  disabled,
  onChange,
}: {
  value: Edit;
  markdown: boolean;
  disabled: boolean;
  onChange: (edit: Edit) => void;
}) {
  return "text" in value ? (
    <TextEditor text={value.text} markdown={markdown} disabled={disabled} onChange={onChange} />
  ) : (
    <SheetEditor sheets={value.sheets} disabled={disabled} onChange={onChange} />
  );
}

function TextEditor({
  text,
  markdown,
  disabled,
  onChange,
}: {
  text: string;
  markdown: boolean;
  disabled: boolean;
  onChange: (edit: Edit) => void;
}) {
  const area = (
    <textarea
      autoFocus
      value={text}
      disabled={disabled}
      spellCheck={markdown}
      aria-label="Document text"
      onChange={(e) => onChange({ text: e.target.value })}
      className="min-h-0 flex-1 resize-none bg-transparent px-6 py-5 font-mono text-body leading-relaxed text-foreground outline-none"
    />
  );
  if (!markdown)
    return (
      <div className="flex min-h-0 flex-1 overflow-hidden rounded-lg border border-border bg-card">
        {area}
      </div>
    );
  return (
    <div className="grid min-h-0 flex-1 grid-cols-2 overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex min-h-0 flex-col border-r border-border">{area}</div>
      <div className="min-h-0 overflow-auto px-8 py-6">
        <Markdown text={text} />
      </div>
    </div>
  );
}

const MIN_COLUMNS = 6;

function SheetEditor({
  sheets,
  disabled,
  onChange,
}: {
  sheets: { name: string; rows: string[][] }[];
  disabled: boolean;
  onChange: (edit: Edit) => void;
}) {
  const [open, setOpen] = useState(0);
  const sheet = sheets[open] ?? sheets[0]!;
  const rows = sheet.rows;
  const width = useMemo(
    () =>
      Math.max(
        MIN_COLUMNS,
        rows.reduce((most, r) => Math.max(most, r.length), 0),
      ),
    [rows],
  );
  const update = (next: string[][]) => {
    const all = sheets.map((s, i) => (i === open ? { ...s, rows: next } : s));
    onChange({ sheets: all });
  };
  const count = rows.length + 1;
  const { scroller, items, before, after, scrollToIndex } = useSheetRows(count);
  const down = (e: KeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const next = r + (e.shiftKey ? -1 : 1);
    if (next < 0) return;
    if (next >= count - 1) update([...rows, []]);
    scrollToIndex(next);
    requestAnimationFrame(() =>
      scroller.current?.querySelector<HTMLInputElement>(`[data-cell="${next}:${c}"]`)?.focus(),
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card">
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto">
        <table className="w-max min-w-full border-collapse text-body">
          <thead className="sticky top-0 z-10 bg-card">
            <tr>
              <th className="w-10 border-b border-border" />
              {Array.from({ length: width }, (_, j) => (
                <th
                  key={j}
                  className="min-w-32 border-b border-l border-border px-2 py-1 text-center text-xs font-normal text-muted-foreground"
                >
                  {columnName(j)}
                </th>
              ))}
              <th className="border-b border-l border-border px-1">
                <IconButton
                  label="Add a column"
                  size="icon-xs"
                  disabled={disabled}
                  onClick={() =>
                    update(rows.map((r) => [...r, ...Array(width - r.length).fill(""), ""]))
                  }
                  className="rounded-md"
                >
                  <PlusIcon />
                </IconButton>
              </th>
            </tr>
          </thead>
          <tbody>
            {before > 0 ? <tr aria-hidden style={{ height: before }} /> : null}
            {items.map(({ index: r }) =>
              r === count - 1 ? (
                <tr key="add" style={{ height: ROW_HEIGHT }}>
                  <td colSpan={width + 2} className="px-2">
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      disabled={disabled}
                      onClick={() => update([...rows, []])}
                      className="h-7 rounded-md"
                    >
                      <PlusIcon />
                      Add a row
                    </Button>
                  </td>
                </tr>
              ) : (
                <tr key={r} style={{ height: ROW_HEIGHT }} className={cn(r === 0 && "font-medium")}>
                  <td className="px-2 text-right text-xs text-muted-foreground tabular-nums">
                    {r + 1}
                  </td>
                  {Array.from({ length: width }, (_, c) => (
                    <td key={c} className="border-t border-l border-border p-0">
                      <input
                        data-cell={`${r}:${c}`}
                        value={rows[r]?.[c] ?? ""}
                        disabled={disabled}
                        aria-label={`${columnName(c)}${r + 1}`}
                        onChange={(e) => update(editCell(rows, r, c, e.target.value))}
                        onKeyDown={(e) => down(e, r, c)}
                        className="h-8 w-full min-w-32 bg-transparent px-2 text-foreground outline-none focus:bg-accent-surface/40 focus:ring-2 focus:ring-focus-ring focus:ring-inset"
                      />
                    </td>
                  ))}
                  <td className="border-t border-l border-border" />
                </tr>
              ),
            )}
            {after > 0 ? <tr aria-hidden style={{ height: after }} /> : null}
          </tbody>
        </table>
      </div>
      <SheetTabs sheets={sheets} open={open} onChange={setOpen} />
    </div>
  );
}
