import { useRef, useState, type DragEvent } from "react";
import { toast } from "@otter/ui/components/toast";
import { PaperclipIcon } from "lucide-react";
import { mailApi } from "../../client/api.ts";
import { AttachmentPreview } from "@otter/otter-web/extension-kit/shell/attachment-preview";
import { attachmentPreview } from "@otter/client/file-preview";
import type { ComposeAttachment } from "../../client/types.ts";
import { Chip, ChipRemove } from "@otter/ui/components/chip";

import {
  totalAttachmentBytes,
  MAX_ATTACHMENT_TOTAL_BYTES,
} from "../../client/compose-attachments.ts";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function pickComposeAttachments(
  existing: ComposeAttachment[],
): Promise<ComposeAttachment[]> {
  const existingBytes = totalAttachmentBytes(existing);
  try {
    const res = await mailApi.pickAttachments(existingBytes);
    if (res.error) toast.error(res.error);
    return (res.attachments ?? []).map((attachment) => ({
      ...attachment,
      key: crypto.randomUUID(),
    }));
  } catch {
    toast.error("Could not attach files");
    return [];
  }
}

function readFileAsAttachment(file: File): Promise<ComposeAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("error", () => reject(reader.error ?? new Error("read failed")), {
      once: true,
    });
    reader.addEventListener(
      "load",
      () => {
        const result = String(reader.result ?? "");
        const comma = result.indexOf(",");
        resolve({
          key: crypto.randomUUID(),
          name: file.name || "attachment",
          mimeType: file.type || "application/octet-stream",
          size: file.size,
          base64: comma >= 0 ? result.slice(comma + 1) : "",
        });
      },
      { once: true },
    );
    reader.readAsDataURL(file);
  });
}

export async function filesToComposeAttachments(
  files: File[],
  existing: ComposeAttachment[],
): Promise<ComposeAttachment[]> {
  let total = totalAttachmentBytes(existing);
  const out: ComposeAttachment[] = [];
  let skipped = false;
  for (const file of files) {
    if (total + file.size > MAX_ATTACHMENT_TOTAL_BYTES) {
      skipped = true;
      continue;
    }
    try {
      out.push(await readFileAsAttachment(file));
      total += file.size;
    } catch {
      skipped = true;
    }
  }
  if (skipped) toast.error("Some files were skipped (25 MB total limit)");
  return out;
}

export function useComposeFileDrop(
  onFiles: (files: File[]) => void,
  disabled?: boolean,
): { isDragging: boolean; dropProps: Record<string, (e: DragEvent) => void> } {
  const [isDragging, setIsDragging] = useState(false);
  const depth = useRef(0);
  const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  return {
    isDragging,
    dropProps: {
      onDragEnter: (e) => {
        if (disabled || !carriesFiles(e)) return;
        e.preventDefault();
        depth.current += 1;
        setIsDragging(true);
      },
      onDragOver: (e) => {
        if (disabled || !carriesFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      },
      onDragLeave: (e) => {
        if (disabled || !carriesFiles(e)) return;
        // dragenter/leave fire per child element; count depth so leaving a child
        // doesn't dismiss the overlay while still over the container.
        depth.current -= 1;
        if (depth.current <= 0) {
          depth.current = 0;
          setIsDragging(false);
        }
      },
      onDrop: (e) => {
        if (disabled) return;
        e.preventDefault();
        depth.current = 0;
        setIsDragging(false);
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length > 0) onFiles(files);
      },
    },
  };
}

export function ComposeDropOverlay({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035] text-foreground backdrop-blur-sm">
      <PaperclipIcon className="size-6 text-primary" />
      <span className="text-sm font-semibold">Drop files to attach</span>
    </div>
  );
}

export function AttachmentChips({
  attachments,
  onRemove,
}: {
  attachments: ComposeAttachment[] | null;
  onRemove: (index: number) => void;
}) {
  const [previewing, setPreviewing] = useState<ComposeAttachment | null>(null);
  if (!attachments || attachments.length === 0) return null;
  const openInApp = (att: ComposeAttachment) => {
    void mailApi
      .openComposeAttachment({ name: att.name, base64: att.base64 })
      .catch(() => toast.error("Could not open attachment"));
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-5 pb-1 pt-2">
      {attachments.map((att, i) => (
        <Chip key={att.key ?? `${att.name}:${att.mimeType}:${att.size}`} size="md" variant="filled">
          <button
            type="button"
            title={att.name}
            aria-label={`Open ${att.name}`}
            onClick={() =>
              attachmentPreview(att.name, att.mimeType) ? setPreviewing(att) : openInApp(att)
            }
            className="flex min-w-0 cursor-pointer items-center gap-1.5 hover:text-foreground"
          >
            <PaperclipIcon className="size-3 shrink-0 text-faint-foreground" />
            <span className="min-w-0 truncate">{att.name}</span>
          </button>
          <span className="shrink-0 text-faint-foreground">{formatBytes(att.size)}</span>
          <ChipRemove
            label={`Remove ${att.name}`}
            onRemove={() => onRemove(i)}
            className="-me-0 text-faint-foreground hover:bg-foreground/10 hover:text-foreground"
          />
        </Chip>
      ))}
      <AttachmentPreview
        file={
          previewing && {
            name: previewing.name,
            mimeType: previewing.mimeType,
            size: totalAttachmentBytes([previewing]),
            load: async () => previewing.base64,
            onOpen: () => openInApp(previewing),
          }
        }
        onClose={() => setPreviewing(null)}
      />
    </div>
  );
}
