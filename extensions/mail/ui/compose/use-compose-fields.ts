import { useRef, useState } from "react";
import type { MessageDetail } from "../../client/types.ts";
import { useHandlers } from "@otter/client/use-latest";
import type { RichTextBody, RichTextRef } from "@otter/otter-web/extension-kit/editor/rich-text";
import { textToHtml } from "@otter/otter-web/extension-kit/editor/text-to-html";

type Recipients = { to: string; cc: string; bcc: string };
type Initial = Partial<Recipients> & {
  from?: string;
  subject?: string;
  body?: string;
  bodyHtml?: string | null;
};
export type ComposeFields = ReturnType<typeof useComposeFields>;

function addresses(initial: Partial<Recipients>) {
  return {
    to: initial.to ?? "",
    cc: initial.cc ?? "",
    bcc: initial.bcc ?? "",
    ccVisible: !!initial.cc,
    bccVisible: !!initial.bcc,
  };
}

type Change = "edit" | "seed";

export function useComposeFields(initial: Initial = {}) {
  const [pickedAddress, pick] = useState(initial.from);
  const [subject, subjectChanged] = useState(initial.subject ?? "");
  // The editor ref is gone by the time autosave flushes an unmounted composer.
  const [body, bodyChanged] = useState<RichTextBody>(() => ({
    text: initial.body ?? "",
    html: initial.bodyHtml ?? textToHtml(initial.body ?? ""),
  }));
  const [recipients, setRecipients] = useState(() => ({
    ...addresses(initial),
    toEdited: false,
    ccEdited: false,
  }));
  const [edits, setEdits] = useState(0);
  const toRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<RichTextRef>(null);
  const edit = () => setEdits((value) => value + 1);
  const handlers = useHandlers({
    setPickedAddress(address: string, origin: Change = "edit") {
      pick(address);
      if (origin === "edit") edit();
    },
    setSubject(value: string) {
      subjectChanged(value);
      edit();
    },
    setBody(value: RichTextBody, origin: Change = "edit") {
      bodyChanged(value);
      // A rich-text change may leave the plain text identical.
      if (origin === "edit") edit();
    },
    update(patch: Partial<ReturnType<typeof addresses>>) {
      if (patch.to !== undefined || patch.cc !== undefined || patch.bcc !== undefined) edit();
      setRecipients((before) => ({
        ...before,
        ...patch,
        toEdited: before.toEdited || patch.to !== undefined,
        ccEdited: before.ccEdited || patch.cc !== undefined,
      }));
    },
    suggest(next: Pick<Recipients, "to"> & { cc?: string }, reset: boolean) {
      setRecipients((before) => {
        if (reset) return { ...addresses(next), toEdited: false, ccEdited: false };
        return {
          ...before,
          to: before.toEdited ? before.to : next.to,
          cc: before.ccEdited ? before.cc : (next.cc ?? ""),
          ccVisible: before.ccVisible || !!next.cc,
        };
      });
    },
    replace(detail: MessageDetail) {
      pick(detail.fromEmail);
      setRecipients({ ...addresses(detail), toEdited: true, ccEdited: true });
      subjectChanged(detail.subject ?? "");
      const html = detail.bodyHtml ?? textToHtml(detail.bodyText ?? "");
      if (editorRef.current) editorRef.current.setHTML(html);
      else bodyChanged({ text: detail.bodyText ?? "", html });
    },
  });
  return {
    ...handlers,
    recipients,
    toEdited: recipients.toEdited,
    pickedAddress,
    subject,
    ...body,
    edits,
    toRef,
    editorRef,
  };
}
