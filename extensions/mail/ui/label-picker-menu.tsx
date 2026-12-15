import { FolderIcon, TagIcon } from "lucide-react";
import type React from "react";
import { useCapabilities } from "../client/capabilities.ts";
import { useLabels, useModifyThread, useModifyMessage } from "../client/hooks.ts";
import { buildLabelTree, type LabelTreeNode, isAssignableLabel } from "../client/label-tree.ts";
import { moveToFolder } from "../client/archive.ts";
import { ARCHIVE_LABEL_ID } from "../client/label-names.ts";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
} from "@otter/ui/components/dropdown-menu";

type LabelChoicesParams = {
  accountId: string;
  threadId: string;
  messageId?: string;
  labelIds: string[];
  /** Outlook: its folders ("Move to folder") rather than its categories. */
  folders?: boolean;
  /** The folder the list it's moved from shows (`actedFrom`). */
  from?: string;
};

type LabelPickerMenuProps = LabelChoicesParams & {
  /** Trigger element (the trigger's `render`: must accept a ref). */
  children: React.ReactElement;
};

export type LabelMenuKit = {
  Item: React.ComponentType<{ disabled?: boolean; children: React.ReactNode }>;
  CheckboxItem: React.ComponentType<{
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    children: React.ReactNode;
  }>;
  Sub: React.ComponentType<{ label: string; inset?: boolean; children: React.ReactNode }>;
  Separator: React.ComponentType;
};

export function renderLabelMenuNodes(
  nodes: LabelTreeNode[],
  applied: Set<string>,
  onToggle: (labelId: string, checked: boolean) => void,
  kit: LabelMenuKit,
): React.ReactNode {
  const renderNode = (node: LabelTreeNode): React.ReactNode => {
    if (node.children.length === 0) {
      if (!node.label) return null;
      const id = node.label.id;
      return (
        <kit.CheckboxItem
          key={node.key}
          checked={applied.has(id)}
          onCheckedChange={(checked) => onToggle(id, checked)}
        >
          {node.segment}
        </kit.CheckboxItem>
      );
    }
    const selfId = node.label?.id;
    return (
      <kit.Sub key={node.key} label={node.segment} inset>
        {selfId ? (
          <>
            <kit.CheckboxItem
              checked={applied.has(selfId)}
              onCheckedChange={(checked) => onToggle(selfId, checked)}
            >
              {node.segment}
            </kit.CheckboxItem>
            <kit.Separator />
          </>
        ) : null}
        {node.children.map(renderNode)}
      </kit.Sub>
    );
  };
  return nodes.map(renderNode);
}

export function useLabelChoices({
  accountId,
  threadId,
  messageId,
  labelIds,
  folders: outlookFolders = false,
  from,
}: LabelChoicesParams) {
  const labelsQuery = useLabels(accountId);
  const modifyThread = useModifyThread();
  const modifyMessage = useModifyMessage();
  const { multipleLabels, foldersAndCategories, archiveFolder } = useCapabilities(accountId);
  const folders = !multipleLabels || outlookFolders;
  const choices = (labelsQuery.data ?? [])
    .filter(isAssignableLabel)
    .filter((label) => !foldersAndCategories || label.id.startsWith("folder:") === folders);
  const tree = buildLabelTree(choices);
  const applied = new Set(labelIds);

  const toggle = (labelId: string, checked: boolean) => {
    if (folders && !checked) return;
    const change = folders
      ? moveToFolder(labelIds, labelId, choices)
      : {
          addLabelIds: checked ? [labelId] : undefined,
          removeLabelIds: checked ? undefined : [labelId],
        };
    if (messageId) modifyMessage.mutate({ accountId, messageId, ...change });
    else modifyThread.mutate({ accountId, threadId, ...change, from: folders ? from : undefined });
  };

  return {
    tree,
    applied,
    toggle,
    folders,
    archive: folders && !!archiveFolder,
    alsoFolders: foldersAndCategories && !folders,
    title: folders ? "Move to folder" : foldersAndCategories ? "Categorize" : "Label",
    empty: foldersAndCategories ? "No categories" : "No labels",
  };
}

export function renderLabelChoices(
  { tree, applied, toggle, folders, archive, empty }: ReturnType<typeof useLabelChoices>,
  kit: LabelMenuKit,
): React.ReactNode {
  if (!folders) {
    return tree.length === 0 ? (
      <kit.Item disabled>{empty}</kit.Item>
    ) : (
      renderLabelMenuNodes(tree, applied, toggle, kit)
    );
  }
  return (
    <>
      <kit.CheckboxItem
        checked={applied.has("INBOX")}
        onCheckedChange={(checked) => toggle("INBOX", checked)}
      >
        Inbox
      </kit.CheckboxItem>
      {archive ? (
        <kit.CheckboxItem
          checked={applied.has(ARCHIVE_LABEL_ID)}
          onCheckedChange={(checked) => toggle(ARCHIVE_LABEL_ID, checked)}
        >
          Archive
        </kit.CheckboxItem>
      ) : null}
      {tree.length > 0 ? <kit.Separator /> : null}
      {renderLabelMenuNodes(tree, applied, toggle, kit)}
    </>
  );
}

const DROPDOWN_KIT: LabelMenuKit = {
  Item: DropdownMenuItem,
  CheckboxItem: DropdownMenuCheckboxItem,
  Sub: DropdownMenuSub,
  Separator: DropdownMenuSeparator,
};

export function LabelPickerMenu({ children, ...params }: LabelPickerMenuProps) {
  const choices = useLabelChoices(params);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={children} />
      <DropdownMenuContent align="end">
        {choices.folders ? <DropdownMenuLabel>Move to folder</DropdownMenuLabel> : null}
        {renderLabelChoices(choices, DROPDOWN_KIT)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function LabelSubmenu(params: LabelChoicesParams) {
  const choices = useLabelChoices(params);
  return (
    <DropdownMenuSub label={choices.title} icon={choices.folders ? <FolderIcon /> : <TagIcon />}>
      {renderLabelChoices(choices, DROPDOWN_KIT)}
    </DropdownMenuSub>
  );
}
