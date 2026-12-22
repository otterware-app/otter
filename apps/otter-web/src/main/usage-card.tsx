import { chooseUsage, useUsageChoice } from "@otter/client/usage";
import { Button } from "@otter/ui/components/button";
import { toast } from "@otter/ui/components/toast";
import { ChartColumnIcon } from "lucide-react";

import { usageAvailable } from "./usage";

/**
 * Asks once, beside the mail, whoever set up Otter before it asked during setup. Not in
 * development, which sends nothing and starts over with its data.
 */
export function UsageCard() {
  const choice = useUsageChoice();
  if (import.meta.env.DEV || !usageAvailable || choice !== null) return null;
  const choose = (yes: boolean) =>
    void chooseUsage(yes, "prompt").catch((error: unknown) =>
      toast.error(`Could not save: ${String(error)}`),
    );
  return (
    <div className="rounded-xl border border-border/60 bg-card px-3 py-2.5 in-data-window-glass:glass-platter">
      <div className="flex items-center gap-2">
        <ChartColumnIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          Help improve Otter
        </p>
      </div>
      <p className="mt-1 text-xs leading-4 text-muted-foreground">
        Share anonymous usage, never your mail.
      </p>
      <div className="mt-2 grid grid-cols-2 gap-workspace">
        <Button size="xs" onClick={() => choose(true)}>
          Share
        </Button>
        <Button size="xs" onClick={() => choose(false)}>
          Don't share
        </Button>
      </div>
    </div>
  );
}
