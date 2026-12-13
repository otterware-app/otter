import { useEffect, useRef, useState, type PointerEvent } from "react";
import { toast } from "@otter/ui/components/toast";
import { DownloadIcon, ImageIcon, PaperclipIcon } from "lucide-react";
import { useGetAttachment } from "../client/hooks.ts";
import { mailApi } from "../client/api.ts";
import { formatBytes } from "../client/format.ts";
import type { MessageDetail } from "../client/types.ts";
import { features } from "@otter/otter-web/extension-kit/features";
import {
  AttachmentPreview,
  type PreviewFile,
} from "@otter/otter-web/extension-kit/shell/attachment-preview";
import { attachmentPreview } from "@otter/client/file-preview";
import { IconButton } from "@otter/ui/components/button";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
} from "@otter/ui/components/context-menu";

import { loadMessageImage, type MessageAttachment } from "./message-images";
export type DownloadAttachment = (
  messageId: string,
  attachmentId: string,
  filename: string,
  mimeType: string,
) => void;

export function useDownloadAttachment(accountId: string): DownloadAttachment {
  const getAttachment = useGetAttachment();
  return (messageId, attachmentId, filename, mimeType) => {
    void getAttachment
      .mutateAsync({ accountId, messageId, attachmentId, filename, mimeType })
      .then((result) => {
        if (result.saved) toast.success("Saved " + filename);
      })
      .catch(() => toast.error("Could not download attachment"));
  };
}
export function previewFile(
  accountId: string,
  messageId: string,
  attachment: MessageAttachment,
  onSave: () => void,
): PreviewFile {
  const params = { accountId, messageId, attachmentId: attachment.id };
  return {
    name: attachment.filename,
    mimeType: attachment.mimeType,
    size: attachment.size,
    load: async () => (await mailApi.getAttachmentData(params)).base64,
    onSave,
    onOpen: () => {
      void mailApi
        .openAttachment({ ...params, filename: attachment.filename })
        .catch(() => toast.error("Could not open attachment"));
    },
  };
}

function useAttachmentActions(
  accountId: string,
  messageId: string,
  attachment: MessageAttachment,
  onDownload: DownloadAttachment,
) {
  const [opening, setOpening] = useState(false);
  const [previewing, setPreviewing] = useState<PreviewFile | null>(null);
  const pressRef = useRef<{ x: number; y: number } | null>(null);
  const draggedRef = useRef(false);

  const params = {
    accountId,
    messageId,
    attachmentId: attachment.id,
    filename: attachment.filename,
  };

  const save = () => onDownload(messageId, attachment.id, attachment.filename, attachment.mimeType);

  const openInApp = () => {
    if (opening) return;
    setOpening(true);
    void (async () => {
      try {
        await mailApi.openAttachment(params);
      } catch {
        toast.error("Could not open attachment");
      } finally {
        setOpening(false);
      }
    })();
  };

  const previewable = attachmentPreview(attachment.filename, attachment.mimeType) !== null;
  const handleOpen = () => {
    if (draggedRef.current) return;
    if (previewable) setPreviewing(previewFile(accountId, messageId, attachment, save));
    else openInApp();
  };

  const preview = <AttachmentPreview file={previewing} onClose={() => setPreviewing(null)} />;

  const dragProps = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      pressRef.current = { x: e.clientX, y: e.clientY };
      draggedRef.current = false;
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const press = pressRef.current;
      if (!press) return;
      if ((e.buttons & 1) === 0) {
        pressRef.current = null;
        return;
      }
      if (Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) < 5) return;
      pressRef.current = null;
      draggedRef.current = true;
      void mailApi.dragAttachment(params).catch(() => {
        toast.error("Could not export attachment");
      });
    },
    onPointerUp: () => {
      pressRef.current = null;
    },
  };

  return { handleOpen, openInApp, previewable, save, preview, dragProps, opening };
}

function ImageAttachmentTile({
  accountId,
  messageId,
  attachment,
  onDownload,
}: {
  accountId: string;
  messageId: string;
  attachment: MessageAttachment;
  onDownload: DownloadAttachment;
}) {
  const { handleOpen, openInApp, previewable, save, preview, dragProps, opening } =
    useAttachmentActions(accountId, messageId, attachment, onDownload);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    let objectUrl: string | null = null;
    void loadMessageImage({ accountId, messageId, attachmentId: attachment.id }, request.signal)
      .then((data) => {
        if (request.signal.aborted) return;
        const bytes = Uint8Array.from(atob(data.base64), (c) => c.charCodeAt(0));
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: attachment.mimeType }));
        setUrl(objectUrl);
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => {
      request.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [accountId, messageId, attachment.id, attachment.mimeType]);

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div className="group relative w-36 select-none" />}>
        <div
          role="button"
          aria-label={`Open ${attachment.filename}`}
          onClick={handleOpen}
          {...(features.dragOut ? dragProps : {})}
          className={`h-28 w-36 cursor-pointer overflow-hidden rounded-xl border border-border/60 bg-secondary${opening ? " opacity-60" : ""}`}
        >
          {url ? (
            <img
              src={url}
              alt={attachment.filename}
              draggable={false}
              className="h-full w-full object-cover"
            />
          ) : failed ? (
            <div className="flex h-full items-center justify-center">
              <ImageIcon className="size-6 text-faint-foreground" />
            </div>
          ) : (
            <div className="h-full w-full animate-skeleton bg-secondary" />
          )}
        </div>
        <button
          type="button"
          onClick={save}
          aria-label={`Download ${attachment.filename}`}
          className="surface-glass absolute right-1.5 top-1.5 flex size-7 items-center justify-center rounded-pill text-foreground opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
        >
          <DownloadIcon className="size-3.5" />
        </button>
        <div className="mt-1.5 truncate text-xs text-muted-foreground">{attachment.filename}</div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={handleOpen}>Open</ContextMenuItem>
        {previewable && features.openFiles ? (
          <ContextMenuItem onClick={openInApp}>Open in default app</ContextMenuItem>
        ) : null}
        <ContextMenuItem onClick={save}>Save…</ContextMenuItem>
      </ContextMenuContent>
      {preview}
    </ContextMenu>
  );
}

function FileAttachmentRow({
  accountId,
  messageId,
  attachment,
  onDownload,
}: {
  accountId: string;
  messageId: string;
  attachment: MessageAttachment;
  onDownload: DownloadAttachment;
}) {
  const { handleOpen, openInApp, previewable, save, preview, dragProps, opening } =
    useAttachmentActions(accountId, messageId, attachment, onDownload);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div
            role="button"
            aria-label={`Open ${attachment.filename}`}
            onClick={handleOpen}
            {...dragProps}
            className={`flex cursor-pointer select-none items-center gap-3 px-4 py-2 hover:bg-accent-surface/60${opening ? " opacity-60" : ""}`}
          />
        }
      >
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">
          {attachment.filename}
        </span>
        <span className="shrink-0 truncate text-sm text-muted-foreground">
          {attachment.mimeType} · {formatBytes(attachment.size)}
        </span>
        <IconButton
          label={`Download ${attachment.filename}`}
          className="-me-1.5"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            save();
          }}
        >
          <DownloadIcon className="size-3.5" />
        </IconButton>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={handleOpen}>Open</ContextMenuItem>
        {previewable && features.openFiles ? (
          <ContextMenuItem onClick={openInApp}>Open in default app</ContextMenuItem>
        ) : null}
        <ContextMenuItem onClick={save}>Save…</ContextMenuItem>
      </ContextMenuContent>
      {preview}
    </ContextMenu>
  );
}

export function AttachmentList({
  accountId,
  messageId,
  attachments,
  onDownload,
}: {
  accountId: string;
  messageId: string;
  attachments: MessageDetail["attachments"];
  onDownload: DownloadAttachment;
}) {
  if (attachments.length === 0) return null;
  const images = attachments.filter((a) => a.mimeType.startsWith("image/"));
  const files = attachments.filter((a) => !a.mimeType.startsWith("image/"));
  return (
    <div className="mt-4 overflow-hidden rounded-2xl border border-border/60 bg-card">
      <div className="flex items-center gap-3 p-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-surface">
          <PaperclipIcon className="size-4 text-muted-foreground" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="text-sm text-foreground">
            {attachments.length} attachment{attachments.length === 1 ? "" : "s"}
          </span>
          <span className="text-xs tabular-nums text-muted-foreground">
            {formatBytes(attachments.reduce((sum, a) => sum + a.size, 0))}
          </span>
        </span>
      </div>
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-2 border-t border-border/60 p-3">
          {images.map((att) => (
            <ImageAttachmentTile
              key={JSON.stringify([accountId, messageId, att.id, att.mimeType])}
              accountId={accountId}
              messageId={messageId}
              attachment={att}
              onDownload={onDownload}
            />
          ))}
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className="flex flex-col border-t border-border/60 py-1">
          {files.map((att) => (
            <FileAttachmentRow
              key={JSON.stringify([accountId, messageId, att.id, att.mimeType])}
              accountId={accountId}
              messageId={messageId}
              attachment={att}
              onDownload={onDownload}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
