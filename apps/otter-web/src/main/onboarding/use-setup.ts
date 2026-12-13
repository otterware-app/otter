import { useEffect, useMemo, useState } from "react";

import { useAgentProviders } from "@otter/extension-agents/client/agent-providers";
import { useAccounts } from "@otter/extension-mail/client/hooks";
import { track } from "@otter/client/usage";

import { usageAvailable } from "../usage";
import {
  setupProgress,
  useSavedStep,
  initialStep,
  adjacentStep,
  useSetupStage,
} from "./onboarding";

export function useSetup(run: number) {
  const accounts = useAccounts().data ?? [];
  const stage = useSetupStage();
  const saved = useSavedStep();
  const step = initialStep(stage, saved, usageAvailable);
  const [firstLaunch] = useState(() => stage === null);
  const [firstRun] = useState(() => accounts.length === 0);
  // Start the provider checks while the earlier steps are on screen.
  useAgentProviders();
  const progress = useMemo(
    () => setupProgress(step, { run, stage, saved }),
    [run, stage, saved, step],
  );
  useEffect(() => {
    if (progress.enter()) track("setup_step", { step });
  }, [progress, step]);
  const canContinue = step !== "mailbox" || accounts.length > 0;
  const framed = step !== "welcome" && step !== "usage" && step !== "done";
  function next() {
    if (canContinue) progress.go(adjacentStep(step, 1, usageAvailable));
  }
  function back() {
    progress.go(adjacentStep(step, -1, usageAvailable));
  }
  function skip() {
    if (accounts.length > 0) progress.finish();
  }
  function finish(tour: boolean) {
    if (!accounts.length) return progress.go("mailbox");
    if (progress.finish(tour)) track("setup_finished");
  }
  return { accounts, step, firstLaunch, firstRun, canContinue, framed, next, back, skip, finish };
}
