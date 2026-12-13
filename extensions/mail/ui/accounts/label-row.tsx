import { useState, type ReactNode } from "react";
import { PLACE } from "@otter/otter-web/extension-kit/place-menu";
import { ChevronDownIcon, TagIcon, FolderIcon } from "lucide-react";
import type { MailLabel } from "../../client/types.ts";
import { SidebarRow } from "@otter/ui/components/sidebar";
import { badgeProps, type BadgeStyle } from "@otter/otter-web/extension-kit/shell/sidebar-layout";
import { isAssignableLabel, type LabelTreeNode } from "../../client/label-tree.ts";
import { folderKeyDown } from "./folders";
import { canNest, startLabelDrag } from "./label-drag";
import { LabelMenu } from "./label-menu";
import type { LabelActions } from "./use-label-actions";
import { useLabelDrop } from "./use-label-drop";

function labelIcon(label?: MailLabel): ReactNode {
  if (label?.id.startsWith("folder:")) return <FolderIcon className="size-4" />;
  const color = label?.color?.backgroundColor;
  if (color) {
    return <TagIcon className="size-4 fill-current" style={{ color }} />;
  }
  return <TagIcon className="size-4" />;
}

type LabelRows = Pick<LabelActions, "menu" | "drag"> & {
  badge: BadgeStyle;
  selectedLabelId: string;
};

export function LabelRow({
  node,
  depth,
  ...rows
}: LabelRows & {
  node: LabelTreeNode;
  depth: number;
}): ReactNode {
  const [open, setOpen] = useState(true);
  const { label, children } = node;
  const hasChildren = children.length > 0;
  const selectable = label && isAssignableLabel(label);
  const { active, ...drop } = useLabelDrop(rows.drag, label ?? null);
  const row = (
    <SidebarRow
      icon={
        hasChildren ? (
          <span aria-hidden data-disclosure className="flex items-center">
            <ChevronDownIcon
              className={["size-4 transition-transform", open ? "" : "-rotate-90"].join(" ")}
            />
          </span>
        ) : (
          labelIcon(label)
        )
      }
      title={node.segment}
      depth={depth}
      selected={label?.id === rows.selectedLabelId}
      {...badgeProps(Math.max(label?.unread ?? 0, 0), rows.badge)}
      aria-expanded={hasChildren ? open : undefined}
      disabled={!selectable && !hasChildren}
      {...(selectable ? PLACE : {})}
      {...(selectable ? drop : {})}
      draggable={selectable && canNest(label)}
      onDragStart={(event) => {
        if (label && canNest(label)) startLabelDrag(event.dataTransfer, rows.drag.mailboxId, label);
      }}
      dropActive={active}
      onKeyDown={(event) => folderKeyDown(event, hasChildren ? setOpen : undefined)}
      onClick={(event) => {
        const disclosure =
          event.target instanceof Element && event.target.closest("[data-disclosure]");
        if (hasChildren && (disclosure || !selectable)) setOpen((value) => !value);
        else if (selectable) rows.menu.select(label.id);
      }}
    />
  );
  return (
    <>
      {selectable ? (
        <LabelMenu label={label} menu={rows.menu}>
          {row}
        </LabelMenu>
      ) : (
        row
      )}
      {open
        ? children.map((child) => (
            <LabelRow key={child.key} node={child} depth={depth + 1} {...rows} />
          ))
        : null}
    </>
  );
}
