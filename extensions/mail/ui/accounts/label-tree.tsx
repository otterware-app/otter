import { PlusIcon } from "lucide-react";
import type { MailLabel } from "../../client/types.ts";
import { SidebarSection, SidebarSectionAction, SidebarRow } from "@otter/ui/components/sidebar";
import type { MailCapabilities } from "@otter/contracts";
import type { BadgeStyle } from "@otter/otter-web/extension-kit/shell/sidebar-layout";
import { folderKeyDown, type FolderSelection } from "./folders";
import { LabelDialogs } from "./label-dialogs";
import { LabelRow } from "./label-row";
import { labelNoun, labelSections } from "./label-sections";
import { useLabelActions } from "./use-label-actions";
import { useLabelDrop } from "./use-label-drop";

export function LabelTree({
  mailboxId,
  capabilities,
  labels,
  badge,
  ...selection
}: FolderSelection & {
  mailboxId: string;
  capabilities: MailCapabilities;
  labels: MailLabel[];
  badge: BadgeStyle;
}) {
  const { menu, dialog, drag } = useLabelActions(mailboxId, capabilities, labels, selection);
  const root = useLabelDrop(drag, null);
  const noun = labelNoun(capabilities).toLowerCase();
  const createLabel = () => menu.edit({ kind: "create", value: "" });
  const { depth = 0, selectedLabelId } = selection;
  return (
    <>
      {labelSections(labels, capabilities).map(({ title, nodes, nested, create }) => {
        if (!nodes.length) {
          return create ? (
            <SidebarRow
              key={title}
              icon={<PlusIcon className="size-4" />}
              title={`New ${noun}`}
              depth={depth}
              onKeyDown={(event) => folderKeyDown(event)}
              onClick={createLabel}
            />
          ) : null;
        }
        return (
          <SidebarSection
            key={title}
            title={title}
            depth={depth}
            action={
              create ? (
                <SidebarSectionAction label={`Add ${noun}`} onClick={createLabel} />
              ) : undefined
            }
            dropZone={nested ? root : undefined}
          >
            {nodes.map((node) => (
              <LabelRow
                key={node.key}
                node={node}
                depth={depth}
                selectedLabelId={selectedLabelId}
                badge={badge}
                menu={menu}
                drag={drag}
              />
            ))}
          </SidebarSection>
        );
      })}
      <LabelDialogs {...dialog} />
    </>
  );
}
