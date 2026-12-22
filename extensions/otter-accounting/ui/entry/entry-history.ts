import type { Category, EntryDetail, LayerPatch } from "../../shared/api";
import { categoryLabel } from "../../shared/filters";

type HistoryStep = EntryDetail["history"][number];
type Decision = LayerPatch & { pairedWith?: string | null };

export function historyStepText(step: HistoryStep, categories: Category[]): string {
  const text = step.kind === "line" ? lineChange(step) : decisionText(step, categories);
  return step.undoes ? `${text} (undo)` : text;
}

function lineChange({ before, after }: HistoryStep) {
  if (before === null) return "Added";
  return after === null ? "Deleted" : "Edited";
}

function decisionText({ after }: HistoryStep, categories: Category[]) {
  const decision = (after ?? {}) as Decision;
  const { merchant, tags } = decision;
  const text =
    [
      ...setOrCleared(decision, "pairedWith", "paired as a transfer", "unpaired"),
      ...proofChange(decision),
      ...categoryChange(decision, categories),
      ...setOrCleared(decision, "tabId", "marked as owed", "no longer owed"),
      ...setOrCleared(decision, "merchant", `merchant: ${merchant}`, "merchant cleared"),
      ...setOrCleared(decision, "note", "note changed", "note cleared"),
      ...setOrCleared(decision, "tags", `tags: ${tags?.join(", ")}`, "tags cleared"),
    ].join(", ") || "edited";
  return `${text[0]!.toUpperCase()}${text.slice(1)}`;
}

function setOrCleared(decision: Decision, key: keyof Decision, set: string, cleared: string) {
  if (!(key in decision)) return [];
  const value = decision[key];
  const isSet = Array.isArray(value) ? value.length > 0 : Boolean(value);
  return [isSet ? set : cleared];
}

const PROOF_MARKS = {
  missing: "proof marked missing",
  not_required: "marked as needing no proof",
};

function proofChange(decision: Decision) {
  if ("proofIds" in decision)
    return setOrCleared(decision, "proofIds", "proof attached", "proof detached");
  if (!("proofMark" in decision)) return [];
  return [decision.proofMark ? PROOF_MARKS[decision.proofMark] : "proof mark cleared"];
}

function categoryChange(decision: Decision, categories: Category[]) {
  if (decision.splits?.length) return [`split in ${decision.splits.length}`];
  const name = categoryLabel(categories, decision.categoryId ?? null) ?? "one since removed";
  return setOrCleared(decision, "categoryId", `category: ${name}`, "category cleared");
}
