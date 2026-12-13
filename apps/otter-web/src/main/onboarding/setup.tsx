import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, LoaderIcon } from "lucide-react";

import { useGlobalSyncStatus } from "@otter/extension-mail/client/hooks";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";

import { WindowTitle } from "../shell/top-bar";
import { AgentStep } from "./agent-step";
import { DoneStep } from "./done-step";
import { HabitsStep } from "./habits-step";
import { KeysStep } from "./keys-step";
import { LookStep } from "./look-step";
import { MailField } from "./mail-field";
import { MailboxStep } from "./mailbox-step";
import { useSetupRun, STEPS, type Step } from "./onboarding";
import { UsageStep } from "./usage-step";
import { useSetup } from "./use-setup";
import { WelcomeStep } from "./welcome-step";

const PROGRESS: { step: Step; label: string }[] = [
  { step: "mailbox", label: "Mail" },
  { step: "look", label: "Look" },
  { step: "habits", label: "Habits" },
  { step: "agent", label: "Agent" },
  { step: "keys", label: "Keys" },
];

export function SetupFlow() {
  const run = useSetupRun();
  return <SetupSession key={run} run={run} />;
}

function SetupSession({ run }: { run: number }) {
  const { accounts, firstRun, firstLaunch, step, next, back, finish, skip, framed, canContinue } =
    useSetup(run);
  return (
    <div className="flex h-full flex-col bg-frame text-foreground">
      <div className="flex shrink-0">
        <WindowTitle className="flex-1" />
      </div>
      <div className="relative isolate mx-1 mb-1 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/70 bg-canvas">
        <MailField />
        <header className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 px-5 pt-4">
          <span />
          {framed ? <Progress step={step} /> : <span />}
          <div className="flex justify-end">
            {accounts.length > 0 && step !== "done" ? (
              <Button variant="ghost-muted" size="sm" onClick={skip}>
                Skip setup
              </Button>
            ) : null}
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {/* Clips the step's slide in, which would otherwise overflow for a
              moment and bring in a scrollbar that nudges the page sideways. */}
          <div className="flex min-h-full overflow-clip">
            <div
              key={step}
              className="mx-auto flex w-full max-w-[48rem] flex-col justify-center px-8 py-10 motion-safe:animate-[onboarding-in_360ms_var(--ease-drawer)]"
            >
              {step === "welcome" ? <WelcomeStep onStart={next} /> : null}
              {step === "usage" ? <UsageStep firstLaunch={firstLaunch} onChosen={next} /> : null}
              {step === "mailbox" ? <MailboxStep accounts={accounts} /> : null}
              {step === "look" ? <LookStep /> : null}
              {step === "habits" ? <HabitsStep /> : null}
              {step === "agent" ? <AgentStep firstRun={firstRun} /> : null}
              {step === "keys" ? <KeysStep /> : null}
              {step === "done" ? <DoneStep finish={finish} /> : null}
            </div>
          </div>
        </div>

        {framed ? (
          <footer className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 border-t border-border/50 px-5 py-3">
            <div>
              <Button variant="ghost-muted" onClick={back}>
                <ArrowLeftIcon />
                Back
              </Button>
            </div>
            <SyncNote accounts={accounts} />
            <div className="flex justify-end">
              <Button variant="primary" disabled={!canContinue} onClick={next}>
                {step === "keys" ? "Finish" : "Continue"}
                <ArrowRightIcon />
              </Button>
            </div>
          </footer>
        ) : null}
      </div>
    </div>
  );
}

function Progress({ step }: { step: Step }) {
  const at = STEPS.indexOf(step);
  return (
    <ol className="flex items-center gap-1" aria-label="Setup progress">
      {PROGRESS.map((p, i) => {
        const done = STEPS.indexOf(p.step) < at;
        const current = p.step === step;
        return (
          <li key={p.step} className="flex items-center gap-1">
            {i > 0 ? <span aria-hidden className="h-px w-5 bg-border" /> : null}
            <span
              aria-current={current ? "step" : undefined}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-pill px-2.5 text-body",
                current
                  ? "bg-accent-surface text-foreground"
                  : done
                    ? "text-foreground/80"
                    : "text-muted-foreground",
              )}
            >
              {done ? <CheckIcon className="size-3.5 text-success" /> : null}
              {p.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function SyncNote({ accounts }: { accounts: MailAccount[] }) {
  const sync = useGlobalSyncStatus(accounts.map((a) => a.id));
  if (!sync.syncing) return <span />;
  return (
    <span className="flex min-w-0 items-center gap-2 text-body text-muted-foreground">
      <LoaderIcon className="size-3.5 shrink-0 animate-spin" />
      <span className="truncate tabular-nums">{sync.label}</span>
    </span>
  );
}
