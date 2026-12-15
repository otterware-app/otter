import { useState, useContext } from "react";
import { useDetached, DockVisible } from "./workspace";
import { TimePicker } from "../mail-schedule";
import { useCapabilities } from "../../client/capabilities.ts";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { PaperclipIcon, Trash2Icon, TypeIcon } from "lucide-react";
import { isOverlayOpen } from "@otter/otter-web/extension-kit/keybindings/targets";
import { matchesCommand } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { Button, IconButton } from "@otter/ui/components/button";
import { Textarea } from "@otter/ui/components/textarea";
import { cn } from "@otter/ui/lib/utils";

// Keep the full thread behind the overlay, with enough scroll range to reveal its last line.
function reserveComposerSpace(node: HTMLDivElement | null) {
  if (!node) return;
  let frame: HTMLElement | null | undefined;
  const measure = () => {
    const parent = node.parentElement;
    frame = parent?.hasAttribute("data-compose-mount")
      ? parent.parentElement?.parentElement
      : parent;
    frame?.style.setProperty("--composer-height", node.offsetHeight + "px");
  };
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(node);
  return () => {
    observer.disconnect();
    frame?.style.removeProperty("--composer-height");
  };
}

export function ThreadComposer(props: ComponentPropsWithoutRef<"div">) {
  const detached = useDetached();
  const docked = useContext(DockVisible);
  return (
    <div
      ref={detached ? undefined : reserveComposerSpace}
      data-inline-compose=""
      className={
        detached
          ? "flex min-h-0 flex-1 flex-col"
          : cn(
              "pointer-events-none absolute inset-x-0 bottom-0 z-10 mx-auto flex max-h-[65%] max-w-(--reading-width) flex-col px-[clamp(0.75rem,5%,2rem)] pb-4 pt-1",
              docked && "pb-16",
            )
      }
      {...props}
    />
  );
}

export function ComposerCard({
  onSend,
  variant = "card",
  className,
  children,
}: {
  onSend: () => void;
  variant?: "card" | "plain";
  className?: string;
  children: ReactNode;
}) {
  const detached = useDetached();
  const docked = useContext(DockVisible);
  return (
    <div
      data-composer=""
      className={cn(
        "flex min-w-0 flex-col",
        variant === "plain" && docked && !detached && "pb-14",
        variant === "card" && detached && "min-h-0 flex-1 overflow-y-auto",
        variant === "card" &&
          !detached &&
          "composer-glass pointer-events-auto overflow-y-auto *:shrink-0",
        className,
      )}
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.nativeEvent.isComposing) return;
        if (matchesCommand(e.nativeEvent, "composer.send") && !isOverlayOpen()) {
          e.preventDefault();
          onSend();
        }
      }}
    >
      {children}
    </div>
  );
}

export function ComposerField({
  label,
  trailing,
  children,
}: {
  label: string;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-10 items-start gap-3 border-b border-border/40 px-5 py-1 text-sm">
      <span className="flex h-8 w-14 shrink-0 items-center text-sm text-muted-foreground">
        {label}
      </span>
      <div className="flex min-h-8 min-w-0 flex-1 items-center">{children}</div>
      {trailing ? (
        <div className="flex h-8 shrink-0 items-center gap-workspace">{trailing}</div>
      ) : null}
    </div>
  );
}

export function CcBccToggles({
  showCc,
  showBcc,
  onShowCc,
  onShowBcc,
}: {
  showCc: boolean;
  showBcc: boolean;
  onShowCc: () => void;
  onShowBcc: () => void;
}) {
  const toggle = "rounded-pill bg-foreground/5 px-2.5 text-body text-muted-foreground";
  return (
    <>
      {!showCc ? (
        <Button variant="ghost-muted" size="xs" className={toggle} onClick={onShowCc}>
          Cc
        </Button>
      ) : null}
      {!showBcc ? (
        <Button variant="ghost-muted" size="xs" className={toggle} onClick={onShowBcc}>
          Bcc
        </Button>
      ) : null}
    </>
  );
}

export function SubjectInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Textarea
      rows={1}
      value={value}
      onChange={(e) => {
        const field = e.target;
        // A pasted line break becomes a space. Written to the field before React
        // renders the value, the caret stays where the paste ended.
        if (/[\r\n]/.test(field.value)) {
          const caret = field.value.slice(0, field.selectionStart).replace(/[\r\n]+/g, " ");
          field.value = field.value.replace(/[\r\n]+/g, " ");
          field.setSelectionRange(caret.length, caret.length);
        }
        onChange(field.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault();
      }}
      aria-label="Subject"
      className="min-h-0 flex-1 border-0 bg-transparent px-0 font-medium focus-visible:bg-transparent focus-visible:ring-0"
    />
  );
}

export function ComposerFooter({
  signature,
  toolbarRef,
  onAttach,
  attachDisabled,
  onDiscard,
  discardDisabled,
  status,
  statusTone = "muted",
  accountId,
  canSend,
  onSend,
  onSchedule,
  className,
}: {
  signature?: ReactNode;
  toolbarRef: React.Ref<HTMLDivElement>;
  onAttach: () => void;
  attachDisabled?: boolean;
  onDiscard: () => void;
  discardDisabled: boolean;
  status?: ReactNode;
  statusTone?: "muted" | "error";
  accountId: string | null | undefined;
  canSend: boolean;
  onSend: () => void;
  onSchedule: (time: number) => Promise<unknown>;
  className?: string;
}) {
  const capabilities = useCapabilities(accountId);
  const [format, setFormat] = useState(false);
  return (
    <div className={cn("@container shrink-0 px-3 pb-3 pt-2", className)}>
      <div className="flex flex-wrap items-center gap-workspace">
        <div ref={toolbarRef} className={format ? "min-w-0 basis-full empty:hidden" : "hidden"} />
        <div className="composer-tools shrink-0 gap-0.5">
          <HintTooltip label="Formatting">
            <IconButton
              label="Formatting"
              aria-pressed={format}
              onClick={() => setFormat((v) => !v)}
            >
              <TypeIcon className="size-4" />
            </IconButton>
          </HintTooltip>
          {signature}
          <HintTooltip label="Attach files">
            <IconButton label="Attach files" disabled={attachDisabled} onClick={onAttach}>
              <PaperclipIcon className="size-4" />
            </IconButton>
          </HintTooltip>
          <HintTooltip label="Discard draft">
            <IconButton
              label="Discard draft"
              onClick={onDiscard}
              disabled={discardDisabled}
              className="hover:text-destructive-foreground"
            >
              <Trash2Icon className="size-4" />
            </IconButton>
          </HintTooltip>
        </div>
        {status ? (
          <span
            className={cn(
              "min-w-0 text-xs",
              statusTone === "error"
                ? "order-last basis-full wrap-anywhere text-destructive-foreground"
                : "flex-1 truncate text-faint-foreground",
            )}
          >
            {status}
          </span>
        ) : null}
        <div className="ms-auto flex shrink-0 items-center gap-px">
          <Button
            variant="primary"
            onClick={onSend}
            disabled={!canSend}
            className="gap-2 rounded-s-full rounded-e-sm px-4 font-medium disabled:opacity-45 data-disabled:opacity-45"
          >
            Send
            <ShortcutText command="composer.send" className="text-body font-normal opacity-60" />
          </Button>
          <TimePicker
            split
            title="Schedule send"
            onServer={capabilities.serverScheduledSend}
            disabled={!canSend}
            onChoose={onSchedule}
          />
        </div>
      </div>
    </div>
  );
}

export function ComposeDocument({
  fields,
  editor,
  attachments,
  footer,
}: {
  fields: ReactNode;
  editor: ReactNode;
  attachments?: ReactNode;
  footer: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="te-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-2 pt-2">
          {fields}
          <div className="flex min-h-0 flex-1 flex-col">{editor}</div>
          {attachments}
        </div>
      </div>
      <div className="shrink-0">
        <div className="mx-auto w-full max-w-3xl px-2">{footer}</div>
      </div>
    </div>
  );
}
