import type { ReactNode } from "react";

import { cn } from "@otter/ui/lib/utils";

export function StepHeader({ title, description }: { title: ReactNode; description?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-col items-center gap-2 text-center text-balance">
      <h1 className="text-3xl font-medium leading-9 tracking-[-0.015em] text-foreground">
        {title}
      </h1>
      {description ? (
        <p className="max-w-[34rem] text-md leading-6 text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="mb-3 px-1 text-sm font-medium text-foreground">{children}</h2>;
}

export function ChoiceCard({
  icon,
  title,
  description,
  selected,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  selected?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex cursor-pointer flex-col items-start gap-3 rounded-xl border bg-card p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-default",
        selected
          ? "border-focus-ring ring-1 ring-focus-ring"
          : "border-border/60 hover:border-input enabled:hover:bg-accent-surface/40",
      )}
    >
      <span className="flex size-8 items-center justify-center rounded-lg bg-accent-surface text-foreground [&_svg]:size-4">
        {icon}
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{title}</span>
        {description ? (
          <span className="text-body leading-[18px] text-muted-foreground">{description}</span>
        ) : null}
      </span>
    </button>
  );
}
