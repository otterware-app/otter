import { useState } from "react";
import { XIcon } from "lucide-react";
import { Button, IconButton } from "@otter/ui/components/button";

const PRESETS = [5, 15, 25];

/** Starts a timer of 1 to 60 minutes, as Itsycal's does. */
export function TimerRow({
  onStart,
  onClose,
}: {
  onStart: (minutes: number) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("10");
  const minutes = Number(text);
  const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= 60;
  return (
    <form
      className="flex h-10 items-center gap-1 border-t border-border/60 pl-3 pr-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onStart(minutes);
      }}
    >
      {PRESETS.map((preset) => (
        <Button key={preset} size="xs" variant="ghost" onClick={() => onStart(preset)}>
          {preset} min
        </Button>
      ))}
      <span className="flex-1" />
      <input
        type="number"
        min={1}
        max={60}
        value={text}
        autoFocus
        aria-label="Minutes"
        onChange={(e) => setText(e.target.value)}
        className="h-6 w-10 rounded-md bg-foreground/[0.05] px-1.5 text-center text-xs tabular-nums text-foreground outline-none [appearance:textfield] focus:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-focus-ring [&::-webkit-inner-spin-button]:appearance-none"
      />
      <Button type="submit" size="xs" variant="primary" disabled={!valid}>
        Start
      </Button>
      <IconButton label="Close timer" size="icon-xs" onClick={onClose}>
        <XIcon />
      </IconButton>
    </form>
  );
}
