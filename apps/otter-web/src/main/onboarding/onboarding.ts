import { useSyncExternalStore } from "react";

import { toast, type ToastId } from "@otter/ui/components/toast";

export type SetupStage = "setup" | "done";

export const STEPS = [
  "welcome",
  "usage",
  "mailbox",
  "look",
  "habits",
  "agent",
  "keys",
  "done",
] as const;
export type Step = (typeof STEPS)[number];

export function initialStep(
  stage: SetupStage | null,
  saved: string | null,
  usageAvailable: boolean,
): Step {
  if (stage === "done") return "mailbox";
  if (saved === "usage" && !usageAvailable) return "mailbox";
  return STEPS.find((step) => step === saved) ?? "welcome";
}

export function adjacentStep(step: Step, by: 1 | -1, usageAvailable: boolean): Step {
  const steps = STEPS.filter((s) => s !== "usage" || usageAvailable);
  const at = steps.indexOf(step);
  return steps[Math.max(0, Math.min(steps.length - 1, at + by))];
}

let setupRun = 0;
let revision = 0;
const STAGE_KEY = "otter:onboarding";
const STEP_KEY = "otter:onboarding:step";

let tourRequested = false;
let tourOffer: ToastId | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STAGE_KEY || e.key === STEP_KEY || e.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function getSetupStage(): SetupStage | null {
  const value = localStorage.getItem(STAGE_KEY);
  return value === "setup" || value === "done" ? value : null;
}

export function useSetupStage(): SetupStage | null {
  return useSyncExternalStore(subscribe, getSetupStage);
}

export function useSetupRun(): number {
  return useSyncExternalStore(subscribe, () => setupRun);
}

export function getSavedStep(): string | null {
  return localStorage.getItem(STEP_KEY);
}

export function useSavedStep(): string | null {
  return useSyncExternalStore(subscribe, getSavedStep);
}

function persistSetup(step?: Step) {
  revision++;
  if (step) localStorage.setItem(STEP_KEY, step);
  else localStorage.removeItem(STEP_KEY);
  localStorage.setItem(STAGE_KEY, "setup");
  emit();
}

export function startSetup(step?: Step): void {
  withdrawTourOffer();
  tourRequested = false;
  setupRun++;
  persistSetup(step);
}

// Changing the saved step or restarting invalidates outstanding callbacks, even
// when the replacement setup happens to open on the same screen.
export function setupProgress(
  step: Step,
  checkpoint = { run: setupRun, stage: getSetupStage(), saved: getSavedStep() },
) {
  const { run, stage, saved } = checkpoint;
  let enteredAt = revision;
  const live = () => run === setupRun && enteredAt === revision;
  const current = () => live() && getSetupStage() === "setup" && getSavedStep() === step;
  return {
    enter() {
      if (!live() || stage !== getSetupStage() || saved !== getSavedStep()) return false;
      if (!current()) {
        persistSetup(step);
        enteredAt = revision;
      }
      return true;
    },
    go(next: Step) {
      if (current() && next !== step) persistSetup(next);
    },
    finish(tour = false) {
      if (!current()) return false;
      localStorage.setItem(STAGE_KEY, "done");
      localStorage.removeItem(STEP_KEY);
      setupRun++;
      tourRequested = tour;
      emit();
      return true;
    },
  };
}

export function markSetUp(): void {
  localStorage.setItem(STAGE_KEY, "done");
  localStorage.removeItem(STEP_KEY);
  emit();
}

export function offerTour(): void {
  withdrawTourOffer();
  tourOffer = toast.info("New to Otter?", {
    description: "A one-minute tour of what it can do.",
    action: { label: "Take the tour", onClick: requestTour },
  });
}

function withdrawTourOffer(): void {
  if (tourOffer) toast.close(tourOffer);
  tourOffer = null;
}

export function requestTour(): void {
  withdrawTourOffer();
  tourRequested = true;
  emit();
}

export function endTour(): void {
  tourRequested = false;
  emit();
}

export function useTourRequested(): boolean {
  return useSyncExternalStore(subscribe, () => tourRequested);
}
