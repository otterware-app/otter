import { useEffect, useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandLabel,
  CommandList,
} from "@otter/ui/components/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@otter/ui/components/dialog";
import type { MailCapabilities } from "@otter/contracts";
import { CheckIcon } from "lucide-react";
import { useCapabilities } from "../client/capabilities.ts";
import { useLabels } from "../client/hooks.ts";
import { buildLabelTree, flattenLabelTree, isAssignableLabel } from "../client/label-tree.ts";
import { labelDisplayName } from "../client/label-names.ts";
import type { MailLabel } from "../client/types.ts";

export type LabelOverlayMode = "label" | "move";

const FOLDER = { noun: "folder", plural: "folders" };
const CATEGORY = { noun: "category", plural: "categories" };
const LABEL = { noun: "label", plural: "labels" };

function overlayCopy(
  mode: LabelOverlayMode,
  { multipleLabels, foldersAndCategories }: MailCapabilities,
) {
  if (mode === "move") {
    const movesToFolder = foldersAndCategories || !multipleLabels;
    return { title: "Move to", ...(movesToFolder ? FOLDER : LABEL) };
  }
  if (foldersAndCategories) return { title: "Categorize", ...(multipleLabels ? CATEGORY : FOLDER) };
  return multipleLabels ? { title: "Label as", ...LABEL } : { title: "Move to folder", ...FOLDER };
}

function overlayChoices(
  mode: LabelOverlayMode,
  { multipleLabels, foldersAndCategories }: MailCapabilities,
  labels: MailLabel[],
  currentLabelId: string | null,
): Choice[] {
  const moving = mode === "move";
  const offersInbox = moving ? currentLabelId !== "INBOX" : !multipleLabels;
  const wantedPrefix = moving ? "folder:" : "category:";
  const offered = (label: MailLabel) =>
    !(moving && label.id === currentLabelId) &&
    (!foldersAndCategories || label.id.startsWith(wantedPrefix));
  const userLabels = flattenLabelTree(buildLabelTree(labels.filter(isAssignableLabel)))
    .map(({ node }) => node.label)
    .filter((label): label is MailLabel => label != null)
    .filter(offered);
  return [
    ...(offersInbox ? [{ id: "INBOX", name: "Inbox" }] : []),
    ...userLabels.map((label) => ({
      id: label.id,
      name: labelDisplayName(label),
      color: label.color?.backgroundColor,
    })),
  ];
}

type Choice = { id: string; name: string; color?: string };

export function LabelOverlay({
  open,
  onOpenChange,
  mode,
  accountId,
  appliedLabelIds,
  currentLabelId,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: LabelOverlayMode;
  accountId: string | null;
  appliedLabelIds: string[];
  currentLabelId: string | null;
  onPick: (labelId: string, wasApplied: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const labelsQuery = useLabels(open ? accountId : null);
  const capabilities = useCapabilities(accountId);
  const applied = new Set(appliedLabelIds);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Reset the picker when its external selection context changes.
    if (open) setQuery("");
  }, [open]);

  const choices = overlayChoices(mode, capabilities, labelsQuery.data ?? [], currentLabelId);
  const { title, noun, plural } = overlayCopy(mode, capabilities);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="large" className="overflow-hidden" showCloseButton={false}>
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Pick a {noun}</DialogDescription>
        </DialogHeader>
        <Command
          items={choices}
          itemToStringValue={(choice: Choice) => choice.name}
          value={query}
          onValueChange={setQuery}
        >
          <CommandInput placeholder={`${title}…`} />
          <CommandLabel>{title}</CommandLabel>
          <CommandEmpty>No {plural} found.</CommandEmpty>
          <CommandList>
            {(choice: Choice) => (
              <CommandItem
                key={choice.id}
                value={choice}
                className="py-2"
                onClick={() => {
                  onOpenChange(false);
                  onPick(choice.id, applied.has(choice.id));
                }}
              >
                <span
                  className={[
                    "size-2.5 rounded-full shrink-0",
                    choice.color ? "" : "bg-foreground-40",
                  ].join(" ")}
                  style={choice.color ? { backgroundColor: choice.color } : undefined}
                />
                <span className="truncate flex-1">{choice.name}</span>
                {mode === "label" && applied.has(choice.id) ? (
                  <CheckIcon className="shrink-0" />
                ) : null}
              </CommandItem>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
