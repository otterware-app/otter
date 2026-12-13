import { useMutation } from "@tanstack/react-query";
import { ChartColumnIcon, CheckIcon } from "lucide-react";

import { chooseUsage, track, useUsageChoice } from "@otter/client/usage";
import { Button } from "@otter/ui/components/button";
import { toast } from "@otter/ui/components/toast";

import { StepHeader } from "./step-controls";

export function UsageStep({
  firstLaunch,
  onChosen,
}: {
  firstLaunch: boolean;
  onChosen: () => void;
}) {
  const choice = useUsageChoice();
  const save = useMutation({ mutationFn: (yes: boolean) => chooseUsage(yes, "setup") });
  const choose = (yes: boolean) =>
    save.mutate(yes, {
      onSuccess: () => {
        if (yes && firstLaunch) track("first_launch");
        onChosen();
      },
      onError: (error) => toast.error("Could not save your choice", { description: String(error) }),
    });
  return (
    <div className="flex flex-col items-center">
      <span className="mb-6 flex size-14 items-center justify-center rounded-full bg-accent-surface text-foreground">
        <ChartColumnIcon className="size-6" />
      </span>
      <StepHeader
        title="Help improve Otter"
        description="Share anonymous usage, never your mail. Otterware sees which features get used and how far setup goes, so it knows what to make better."
      />
      <div className="grid w-full max-w-[36rem] grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5 rounded-xl border border-border/60 bg-card p-4">
          <span className="text-sm font-medium text-foreground">What's shared</span>
          <span className="text-body leading-[18px] text-muted-foreground">
            Counts of what you use, your Otter version and platform, under a random id made on this
            device.
          </span>
        </div>
        <div className="flex flex-col gap-1.5 rounded-xl border border-border/60 bg-card p-4">
          <span className="text-sm font-medium text-foreground">Never</span>
          <span className="text-body leading-[18px] text-muted-foreground">
            Your mail, addresses, contacts, chats or files, and nothing tied to your Otter account.
          </span>
        </div>
      </div>
      <div className="mt-9 flex items-center gap-3">
        <Button
          size="xl"
          className="min-w-36"
          disabled={save.isPending}
          aria-pressed={choice === true}
          onClick={() => choose(true)}
        >
          {choice === true ? <CheckIcon /> : null}
          Share usage
        </Button>
        <Button
          size="xl"
          className="min-w-36"
          disabled={save.isPending}
          aria-pressed={choice === false}
          onClick={() => choose(false)}
        >
          {choice === false ? <CheckIcon /> : null}
          Don't share
        </Button>
      </div>
      <p className="mt-5 text-body text-muted-foreground">
        It applies wherever you're signed in to Otter. Change it any time in Settings → General.
      </p>
    </div>
  );
}
