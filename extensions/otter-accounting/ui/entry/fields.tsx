import { Textarea } from "@otter/ui/components/textarea";
import { useState, type ReactNode } from "react";

export function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-border/60 pt-4">
      <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

export function Note({
  value,
  disabled,
  onCommit,
}: {
  value: string;
  disabled: boolean;
  onCommit: (note: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = async () => {
    if (draft === null) return;
    const note = draft.trim();
    if (note === value || (await onCommit(note)))
      setDraft((latest) => (latest === draft ? null : latest));
  };
  return (
    <Textarea
      value={draft ?? value}
      disabled={disabled}
      placeholder="What it was for"
      className="min-h-9 text-sm"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => void commit()}
    />
  );
}
