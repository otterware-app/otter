import type { ReactElement } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
} from "@otter/ui/components/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
} from "@otter/ui/components/dropdown-menu";

import type { DriveArtifact } from "../shared/api";
import { useDocumentActions, type Action } from "./actions";

export function DocumentContextMenu({
  artifact,
  folderId,
  onGone,
  children,
}: {
  artifact: DriveArtifact;
  folderId: string | undefined;
  onGone?: () => void;
  children: ReactElement;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent className="min-w-56">
        <DocumentMenuItems artifact={artifact} folderId={folderId} onGone={onGone} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function DocumentMenuItems({
  artifact,
  folderId,
  onGone,
}: {
  artifact: DriveArtifact;
  folderId: string | undefined;
  onGone?: () => void;
}) {
  const actions = useDocumentActions(artifact, { folderId, onGone });
  return <ActionItems actions={actions} menu="context" />;
}

export function ActionItems({
  actions,
  menu,
}: {
  actions: Action[];
  menu: "context" | "dropdown";
}) {
  const Item = menu === "context" ? ContextMenuItem : DropdownMenuItem;
  const Separator = menu === "context" ? ContextMenuSeparator : DropdownMenuSeparator;
  const shown = actions.filter(
    (a, i) =>
      !("separator" in a) || (i > 0 && i < actions.length - 1 && !("separator" in actions[i + 1]!)),
  );
  return (
    <>
      {shown.map((a) => {
        if ("separator" in a) return <Separator key={a.id} />;
        if ("items" in a) {
          const children = <ActionItems actions={a.items} menu={menu} />;
          return menu === "context" ? (
            <ContextMenuSub key={a.id} label={a.label} icon={<a.Icon />}>
              {children}
            </ContextMenuSub>
          ) : (
            <DropdownMenuSub key={a.id} label={a.label}>
              {children}
            </DropdownMenuSub>
          );
        }
        return (
          <Item
            key={a.id}
            icon={<a.Icon />}
            variant={a.destructive ? "destructive" : undefined}
            onClick={() => a.run()}
          >
            {a.label}
          </Item>
        );
      })}
    </>
  );
}
