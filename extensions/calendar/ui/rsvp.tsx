import type { RsvpResponse } from "@otter/contracts/calendar";
import { Toggle, ToggleGroup } from "@otter/ui/components/toggle-group";
import { CheckIcon } from "lucide-react";

const CHOICES: [RsvpResponse, string][] = [
  ["accepted", "Yes"],
  ["declined", "No"],
  ["tentative", "Maybe"],
];

export function Rsvp({
  value,
  onChange,
  disabled,
  className,
}: {
  value: RsvpResponse | "needsAction";
  onChange: (response: RsvpResponse) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <ToggleGroup
      aria-label="RSVP"
      value={value === "needsAction" ? [] : [value]}
      disabled={disabled}
      className={className}
    >
      {CHOICES.map(([response, label]) => (
        <Toggle
          key={response}
          value={response}
          onClick={() => onChange(response)}
          className="h-7 min-w-fit grow gap-1 px-1.5 text-body sm:text-body"
        >
          {value === response ? <CheckIcon className="size-3" aria-hidden /> : null}
          {label}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
