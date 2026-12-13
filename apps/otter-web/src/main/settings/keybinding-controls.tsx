import { Button } from "@otter/ui/components/button";
import { keyboardOnlyFocus } from "@otter/ui/components/dropdown-menu";
import { Input } from "@otter/ui/components/input";
import { Popover, PopoverPopup, PopoverTrigger } from "@otter/ui/components/popover";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { WHEN_VARIABLES, type KeybindingRule } from "../keybindings/commands";
import {
  formatShortcut,
  normalizeWhen,
  parseShortcut,
  parseWhen,
  strokeFromEvent,
  strokeHasModifier,
} from "../keybindings/keys";
import { upsertKeybinding } from "../keybindings/store";
import { unknownVariables } from "./keybinding-warnings";

/* oxlint-disable react/no-array-index-key -- Shortcut strokes have fixed positions and can repeat the same key. */
function KeyChips({ value }: { value: string }) {
  const shortcut = parseShortcut(value);
  if (!shortcut) return <span className="font-mono text-xs text-muted-foreground">{value}</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-body text-foreground/85">
      {shortcut.map((stroke, i) => (
        <Fragment key={i}>
          {i > 0 ? <span className="text-xs text-faint-foreground">then</span> : null}
          <span className="tracking-[0.12em] last:tracking-normal">{formatShortcut([stroke])}</span>
        </Fragment>
      ))}
    </span>
  );
}
/* oxlint-enable react/no-array-index-key */

const SEQUENCE_WINDOW_MS = 1000;

export function KeyControl({
  value,
  recording,
  onRecordingChange,
  onChange,
}: {
  value: string;
  recording: boolean;
  onRecordingChange: (recording: boolean) => void;
  onChange: (key: string) => void;
}) {
  const [partial, setPartial] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (recording) inputRef.current?.focus();
    // oxlint-disable-next-line react/set-state-in-effect -- Reset the local recording/editing session when its binding or dialog changes.
    else setPartial(null);
  }, [recording]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  if (!recording) {
    return (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onRecordingChange(true)}
        aria-label="Change shortcut"
        className="-me-2.5 rounded-pill"
      >
        {value ? (
          <KeyChips value={value} />
        ) : (
          <span className="text-body text-muted-foreground">Record shortcut</span>
        )}
      </Button>
    );
  }

  const finish = (key: string) => {
    if (timer.current) clearTimeout(timer.current);
    setPartial(null);
    onChange(key);
    onRecordingChange(false);
  };

  return (
    <div data-keybinding-capture="" className="relative">
      <input
        ref={inputRef}
        readOnly
        value={partial ? `${partial} …` : ""}
        placeholder="Press shortcut"
        onBlur={() => (partial ? finish(partial) : onRecordingChange(false))}
        onKeyDown={(e) => {
          if (e.key === "Tab") return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === "Escape" && !partial) {
            onRecordingChange(false);
            return;
          }
          const stroke = strokeFromEvent(e.nativeEvent);
          if (!stroke) return;
          if (partial) {
            finish(`${partial} ${stroke}`);
            return;
          }
          if (!strokeHasModifier(stroke)) {
            setPartial(stroke);
            timer.current = setTimeout(() => finish(stroke), SEQUENCE_WINDOW_MS);
            return;
          }
          finish(stroke);
        }}
        className="h-7 w-40 rounded-pill border border-focus-ring/60 bg-canvas px-3 text-right font-mono text-xs text-foreground outline-none ring-[3px] ring-focus-ring/16 placeholder:font-sans placeholder:text-placeholder"
      />
    </div>
  );
}

export function WhenControl({
  value,
  onChange,
}: {
  value: string;
  onChange: (when: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const draftRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Reset the local recording/editing session when its binding or dialog changes.
    if (open) setDraft(value);
  }, [open, value]);
  const valid = !draft.trim() || parseWhen(draft) !== null;
  const unknown = valid ? unknownVariables(draft) : [];
  const insertVariable = (name: string) =>
    setDraft((d) => {
      const t = d.trim();
      if (!t) return name;
      if (/[!(]$/.test(t)) return `${t}${name}`;
      if (/(&&|\|\|)$/.test(t)) return `${t} ${name}`;
      return `${t} && ${name}`;
    });
  const insertOperator = (op: "!" | "&&" | "||") =>
    setDraft((d) => {
      const t = d.trim();
      if (op === "!") return t && !/[!(]$/.test(t) ? `${t} && !` : `${t}!`;
      return t ? `${t} ${op} ` : t;
    });
  const apply = () => {
    if (!valid) return;
    onChange(draft.trim() ? normalizeWhen(draft) : "");
    setOpen(false);
  };

  return (
    <span className="flex h-6 items-center gap-1.5">
      <span className="text-xs leading-none text-faint-foreground">When</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              variant="ghost"
              size="xs"
              className={cn(
                "min-w-0 shrink px-[calc(--spacing(1.5)-1px)]",
                !value && "text-muted-foreground",
              )}
            />
          }
        >
          <span className="truncate font-mono">{value || "Always"}</span>
          <ChevronDownIcon className="size-3.5 shrink-0 opacity-60" />
        </PopoverTrigger>
        <PopoverPopup
          align="start"
          sideOffset={6}
          padding="none"
          initialFocus={draftRef}
          finalFocus={keyboardOnlyFocus}
          className="w-[min(30rem,calc(100vw-2rem))] rounded-2xl text-foreground before:rounded-[calc(var(--radius-2xl)-1px)]"
        >
          <div className="space-y-3 p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-body text-muted-foreground">When</span>
              <div className="flex items-center gap-1">
                {(["!", "&&", "||"] as const).map((op) => (
                  <Button
                    key={op}
                    variant="ghost-muted"
                    size="xs"
                    className="font-mono"
                    onClick={() => insertOperator(op)}
                  >
                    {op}
                  </Button>
                ))}
              </div>
            </div>
            <Input
              ref={draftRef}
              font="mono"
              value={draft}
              spellCheck={false}
              placeholder="Always"
              aria-invalid={!valid}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  apply();
                }
              }}
              className={cn(
                "px-2.5 text-xs",
                valid
                  ? "border-input focus-visible:border-focus-ring focus-visible:ring-focus-ring/24"
                  : "border-destructive aria-invalid:border-destructive focus-visible:border-destructive focus-visible:ring-destructive/20",
              )}
            />
            {!valid ? (
              <p className="text-xs text-destructive-foreground">
                Use variables with !, &&, ||, and parentheses.
              </p>
            ) : unknown.length > 0 ? (
              <p className="text-xs text-warning-foreground">
                Unknown: {unknown.join(", ")} (always false).
              </p>
            ) : null}
            <div className="flex flex-wrap gap-1">
              {WHEN_VARIABLES.map((name) => (
                <Button
                  key={name}
                  variant="outline"
                  size="xs"
                  onClick={() => insertVariable(name)}
                  className="border-border/70 px-1.5 font-mono text-2xs text-muted-foreground hover:text-foreground"
                >
                  {name}
                </Button>
              ))}
            </div>
            <div className="flex items-center justify-between pt-1">
              <Button variant="ghost-muted" size="xs" onClick={() => setDraft("")}>
                Always
              </Button>
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="xs" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button variant="primary" size="xs" disabled={!valid} onClick={apply}>
                  Done
                </Button>
              </div>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </span>
  );
}

export function WarningIcon({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <HintTooltip label={message}>
      <span
        tabIndex={0}
        aria-label={message}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-warning-foreground outline-none hover:bg-warning/10 focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <TriangleAlertIcon className="size-3.5" />
      </span>
    </HintTooltip>
  );
}

export const saveKeybinding = (rule: KeybindingRule, replace?: KeybindingRule) =>
  upsertKeybinding(rule, replace).catch((error) => {
    toast.error(`Couldn't save keybinding: ${String(error)}`);
  });
