import { useState, useRef } from "react";
import { SignatureIcon } from "lucide-react";
import { Button, IconButton } from "@otter/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@otter/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { RichTextArea, type RichTextRef } from "@otter/otter-web/extension-kit/editor/rich-text";
import { useAccounts } from "../../client/hooks.ts";
import { signatureFor } from "../../client/alias-mailboxes.ts";
import type { useComposer } from "./use-composer";

export function SignatureMenu({
  accountId,
  composer,
}: {
  accountId?: string;
  composer: ReturnType<typeof useComposer>;
}) {
  const account = useAccounts().data?.find((a) => a.id === accountId);
  const original = account && signatureFor(account, composer.from);
  const current = composer.signature;
  const [editing, setEditing] = useState(false);
  const editor = useRef<RichTextRef>(null);
  const apply = () => {
    if (!editor.current) return;
    const html = editor.current.getHTML();
    composer.setSignature(
      editor.current.getText().trim() || /<img\b/i.test(html) ? html : undefined,
    );
    setEditing(false);
  };
  return (
    <>
      <DropdownMenu>
        <HintTooltip label="Signature">
          <DropdownMenuTrigger render={<IconButton label="Signature" />}>
            <SignatureIcon className="size-4" />
          </DropdownMenuTrigger>
        </HintTooltip>
        <DropdownMenuContent align="start">
          {original && (
            <DropdownMenuItem onClick={() => composer.setSignature(original)}>
              {current ? "Restore default signature" : "Insert signature"} · {composer.from}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => setEditing(true)}>
            {current ? "Edit for this message" : "Write a one-time signature"}
          </DropdownMenuItem>
          {current && (
            <DropdownMenuItem onClick={() => composer.setSignature(undefined)}>
              Remove signature
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {editing && (
        <Dialog open onOpenChange={setEditing}>
          <DialogContent showCloseButton>
            <DialogHeader>
              <DialogTitle>Signature for this message</DialogTitle>
              <DialogDescription>
                Your default signature for {composer.from} stays the same.
              </DialogDescription>
            </DialogHeader>
            <RichTextArea
              ref={editor}
              initialHTML={current}
              autoFocus
              ariaLabel="Message signature"
              placeholder="Your sign-off…"
              minHeightClass="min-h-24"
            />
            <div className="flex justify-end gap-2">
              <Button onClick={() => setEditing(false)}>Cancel</Button>
              <Button variant="primary" onClick={apply}>
                Apply
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
