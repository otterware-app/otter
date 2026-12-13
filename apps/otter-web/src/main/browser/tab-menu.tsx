import {
  ArrowUpLeftIcon,
  CopyIcon,
  LinkIcon,
  PinIcon,
  PinOffIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import {
  duplicateTab,
  resetPinnedTab,
  togglePinTab,
  type BrowserTab,
} from "@otter/browser/ui/store";
import { ContextMenuItem, ContextMenuSeparator } from "@otter/ui/components/context-menu";
import { toast } from "@otter/ui/components/toast";
import { canResetPinnedTab, takeBack } from "./tab-actions";

function copyLink(url: string): void {
  void navigator.clipboard.writeText(url).then(
    () => toast.success("Link copied"),
    () => toast.error("Couldn't copy the link"),
  );
}

export function TabMenuItems({
  tab,
  onShow,
  onClose,
  allowCopyLink = false,
}: {
  tab: BrowserTab;
  onShow: (id: string) => void;
  onClose: () => void;
  allowCopyLink?: boolean;
}) {
  return (
    <>
      {tab.chatId ? (
        <ContextMenuItem
          icon={<ArrowUpLeftIcon />}
          onClick={() => {
            if (takeBack(tab)) onShow(tab.id);
          }}
        >
          Move to your tabs
        </ContextMenuItem>
      ) : (
        <>
          {canResetPinnedTab(tab) ? (
            <ContextMenuItem icon={<RotateCcwIcon />} onClick={() => resetPinnedTab(tab.id)}>
              Back to pinned page
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            icon={tab.pinned ? <PinOffIcon /> : <PinIcon />}
            onClick={() => togglePinTab(tab.id)}
          >
            {tab.pinned ? "Unpin tab" : "Pin tab"}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<CopyIcon />}
            onClick={() => {
              const id = duplicateTab(tab.id);
              if (id) onShow(id);
            }}
          >
            Duplicate tab
          </ContextMenuItem>
        </>
      )}
      {allowCopyLink && tab.url ? (
        <ContextMenuItem icon={<LinkIcon />} onClick={() => copyLink(tab.url)}>
          Copy link
        </ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem icon={<XIcon />} onClick={onClose}>
        Close tab
      </ContextMenuItem>
    </>
  );
}
