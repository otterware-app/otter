import { useEffect, useMemo, useRef, useState } from "react";
import { useLatest } from "@otter/client/use-latest";
import { loadMessageAttachments } from "@otter/client/mail/compose-attachments";
import type { ComposeAttachment, MessageDetail } from "@otter/client/mail/types";
import {
  filesToComposeAttachments,
  pickComposeAttachments,
  useComposeFileDrop,
} from "./attachments";

type Source = {
  accountId: string;
  message: MessageDetail | null | undefined;
  retryMessage?: () => void;
};
type Batch = { source: object; files: ComposeAttachment[] | null };

export type ComposeFiles = ReturnType<typeof useComposeFiles>;

export function useComposeFiles(source?: Source) {
  const accountId = source?.accountId;
  const messageId = source?.message?.id;
  const key = useMemo(() => ({ accountId, messageId }), [accountId, messageId]);
  const original = useLatest(source);
  const [batch, setBatch] = useState<Batch>();
  const [added, setAdded] = useState<ComposeAttachment[]>([]);
  const [edited, setEdited] = useState(false);
  const [picking, setPicking] = useState<object | null>(null);
  const download = useRef<{
    key: object;
    files: Promise<ComposeAttachment[]>;
    retained: boolean;
  } | null>(null);
  const pending = useRef<{ key: object } | null>(null);
  const stored = batch?.source === key ? batch : undefined;
  const needsFiles = source && (!source.message || source.message.attachments.length > 0);
  const inherited = stored ? stored.files : needsFiles ? null : [];
  const files = inherited ? [...inherited, ...added] : null;

  useEffect(() => {
    const input = original.current;
    if (stored || !input?.message?.attachments.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { id, attachments } = input.message;
    const request = {
      key,
      files: loadMessageAttachments(input.accountId, id, attachments, signal),
      retained: false,
    };
    download.current = request;
    const complete = (files: ComposeAttachment[] | null) => {
      if (download.current === request) setBatch({ source: key, files });
    };
    void request.files.then(complete, () => complete(null));
    return () => {
      download.current = null;
      if (!request.retained) controller.abort();
    };
  }, [key, original, stored]);

  useEffect(
    () => () => {
      if (pending.current?.key === key) pending.current = null;
    },
    [key],
  );

  const replace = (next: ComposeAttachment[]) => {
    pending.current = null;
    setPicking(null);
    setAdded([]);
    setBatch({ source: key, files: next });
  };
  const pick = async (drop?: File[]) => {
    if (pending.current || !files) return;
    const request = { key };
    pending.current = request;
    setPicking(key);
    try {
      const picked = await (drop
        ? filesToComposeAttachments(drop, files)
        : pickComposeAttachments(files));
      if (request === pending.current && picked.length) {
        setEdited(true);
        setAdded((previous) => [...previous, ...picked]);
      }
    } finally {
      if (request === pending.current) {
        pending.current = null;
        setPicking(null);
      }
    }
  };

  const disabled = files === null || picking === key;
  const drop = useComposeFileDrop((dropped) => void pick(dropped), disabled);
  return {
    ...drop,
    files,
    // Only the final save of an edited draft can outlive the editor.
    finishDownload() {
      const request = download.current;
      if (!request || request.key !== key) return null;
      request.retained = true;
      return request.files.then((files) => [...files, ...added]);
    },
    edited,
    disabled,
    failed: stored?.files === null || !!source?.retryMessage,
    retry: source?.retryMessage ?? (() => setBatch(undefined)),
    replace,
    attach: () => void pick(),
    remove: (index: number) => {
      if (!inherited) return;
      setEdited(true);
      if (index < inherited.length) {
        setBatch({ source: key, files: inherited.filter((_, i) => i !== index) });
      } else {
        setAdded((previous) => previous.filter((_, i) => i !== index - inherited.length));
      }
    },
  };
}
