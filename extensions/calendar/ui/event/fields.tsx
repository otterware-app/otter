import { useState, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { IconButton } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";

export function Header({
  title,
  children,
  onClose,
}: {
  title: string;
  children?: ReactNode;
  onClose: () => void;
}) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-0.5 pl-4 pr-2">
      <span className="flex-1 text-body text-muted-foreground">{title}</span>
      {children}
      <IconButton label="Close" onClick={onClose}>
        <XIcon />
      </IconButton>
    </div>
  );
}

export function Row({
  icon,
  children,
  className,
}: {
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-h-8 items-start gap-3 px-4 py-1", className)}>
      <span className="flex h-6 w-4 shrink-0 items-center justify-center text-muted-foreground [&>svg]:size-[15px]">
        {icon}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export const Divider = () => <div className="my-1.5 h-px bg-border/60" />;

export const EVENT_ACTION =
  "-mx-1.5 min-w-0 justify-start rounded-md px-1.5 text-body data-popup-open:control-pressed";

export const FIELD =
  "w-full min-w-0 rounded-md bg-transparent px-1.5 -mx-1.5 py-0.5 text-body text-foreground outline-none placeholder:text-placeholder hover:bg-accent-surface focus:bg-row-highlight";

export function CommitInput({
  value,
  placeholder,
  onCommit,
  className,
  multiline = false,
}: {
  value: string;
  placeholder: string;
  onCommit: (value: string) => void;
  className?: string;
  multiline?: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    setText(null);
    if (text.trim() !== value.trim()) onCommit(text.trim());
  };
  const props = {
    value: text ?? value,
    placeholder,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
    onBlur: commit,
    className: cn(FIELD, className),
  };
  return multiline ? (
    <textarea
      {...props}
      className={cn(props.className, "max-h-48 resize-none leading-5 [field-sizing:content]")}
    />
  ) : (
    <input
      {...props}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
      }}
    />
  );
}
