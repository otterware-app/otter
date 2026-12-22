import { CheckIcon } from "lucide-react";

import { Button } from "@otter/ui/components/button";

import { ShortcutKeys } from "./keycap";
import { StepHeader } from "./step-controls";

export function DoneStep({ finish }: { finish: (tour: boolean) => void }) {
  return (
    <div className="flex flex-col items-center">
      <span className="mb-6 flex size-14 items-center justify-center rounded-full bg-success/12 text-success motion-safe:animate-[onboarding-pop_420ms_var(--ease-drawer)]">
        <CheckIcon className="size-7" />
      </span>
      <StepHeader
        title="You're all set"
        description="Your mail keeps syncing in the background. Take the one-minute tour to see where everything is, or dive right in."
      />
      <div className="flex items-center gap-3">
        <Button variant="primary" size="xl" onClick={() => finish(true)}>
          Take the tour
        </Button>
        <Button size="xl" onClick={() => finish(false)}>
          Go to my inbox
        </Button>
      </div>
      <div className="mt-10 grid w-full max-w-[32rem] grid-cols-3 gap-3 text-center">
        {(
          [
            ["commandPalette.toggle", "Everything, one search away"],
            ["keybindings.show", "The shortcuts that work where you are"],
            ["compose.new", "A new message"],
          ] as const
        ).map(([command, label]) => (
          <div key={command} className="flex flex-col items-center gap-2">
            <ShortcutKeys command={command} />
            <span className="text-body leading-[18px] text-muted-foreground">{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
