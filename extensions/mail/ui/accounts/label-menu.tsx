import {
  AppWindowIcon,
  KeyboardIcon,
  MailOpenIcon,
  PaletteIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import type { ReactNode } from "react";
import { inNewWindow } from "@otter/otter-web/extension-kit/new-window-click";
import type { MailLabel } from "../../client/types.ts";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@otter/ui/components/context-menu";
import { labelNoun } from "./label-sections";
import type { LabelActions } from "./use-label-actions";

export function LabelMenu({
  label,
  menu,
  children,
}: {
  label: MailLabel;
  menu: LabelActions["menu"];
  children: ReactNode;
}) {
  const { capabilities, select, edit, markRead, shortcut } = menu;
  return (
    <ContextMenu>
      <ContextMenuTrigger>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          icon={<AppWindowIcon />}
          onClick={() => inNewWindow(() => select(label.id))}
        >
          Open in New Window
        </ContextMenuItem>
        <ContextMenuItem icon={<MailOpenIcon />} onClick={() => markRead(label.id)}>
          Mark All as Read
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          icon={<PencilIcon />}
          onClick={() => edit({ kind: "rename", label, value: label.name })}
        >
          Rename…
        </ContextMenuItem>
        {capabilities.labelColors && !label.id.startsWith("folder:") ? (
          <ContextMenuItem icon={<PaletteIcon />} onClick={() => edit({ kind: "color", label })}>
            Change color…
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem
          icon={<KeyboardIcon />}
          accelerator={shortcut(label.name) ?? undefined}
          onClick={() => edit({ kind: "shortcut", label })}
        >
          Keyboard shortcut…
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          icon={<Trash2Icon />}
          variant="destructive"
          onClick={() => edit({ kind: "delete", label })}
        >
          Delete {labelNoun(capabilities, label).toLowerCase()}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
