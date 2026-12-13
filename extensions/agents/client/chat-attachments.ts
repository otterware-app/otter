import { useEffect, useState, useSyncExternalStore } from "react";
import { host } from "@otter/client/host";
import { useLatest } from "@otter/client/use-latest";
import type { ChatSentAttachment } from "@otter/contracts/chats";
import { agentApi, type ChatAttachment } from "./api.ts";
import { captureChatOwner, get, useChats } from "./chat-state.ts";

export type SentAttachment = ChatSentAttachment;

export function formatAttachmentSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}

const IMAGE_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);
const IMAGE_EXTENSIONS = /\.(gif|jpe?g|png|webp)$/i;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;

/** A file picked, pasted or dropped: what the composer knows of it before reading it. */
export type PickedFile = { name: string; type: string; size: number };

/** An image the agent can see: GIF, JPEG, PNG or WebP, by its type or, without one, its name. */
export function isImage(file: PickedFile): boolean {
  return (
    IMAGE_TYPES.has(file.type) ||
    ((!file.type || file.type === "application/octet-stream") && IMAGE_EXTENSIONS.test(file.name))
  );
}

/** Why a file can't be attached, or null when it can. */
export function attachmentProblem(file: PickedFile): string | null {
  const image = isImage(file);
  if (!image && file.type.startsWith("image/") && !/heic|heif/i.test(file.type))
    return `'${file.name}' is not a supported image type. Attach GIF, JPEG, PNG, or WebP images.`;
  if (file.size === 0) return `'${file.name}' is empty or could not be read.`;
  const limit = image ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (file.size > limit)
    return `'${file.name}' exceeds the ${limit / 1024 / 1024} MB attachment limit.`;
  return null;
}

/** A file's extension as its chip shows it ("PDF"), or "File". */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1, dot + 6).toUpperCase() : "File";
}

export type DraftAttachment = {
  key: string;
  name: string;
  kind: "image" | "file";
  size: number;
  /** The app's picture of the image while it's in the composer. */
  previewUrl?: string;
  /** A small JPEG of the image, as a data URL, kept with the sent message. */
  thumb?: string;
  /** Once staged with core: what the message sends. */
  staged?: ChatAttachment;
};

/** What a draft attachment's chip says under its name. */
export const attachmentDetail = (item: DraftAttachment) =>
  item.kind === "image"
    ? "Image"
    : `${extensionOf(item.name)} · ${formatAttachmentSize(item.size)}`;

/**
 * What shows a sent image whole: the copy this device staged when it sent it, else (on another
 * device, or once that's gone) the small picture its message kept.
 */
export async function sentImageSource(file: SentAttachment): Promise<string | undefined> {
  const current = captureChatOwner();
  const local = file.id
    ? await agentApi.stagedAttachmentUri(file.id, file.name).then(
        (r) => r.uri,
        () => null,
      )
    : null;
  return current() ? (local ?? file.thumb) : undefined;
}

/** What the composer asks of the app for the files it attaches. */
export type AttachmentFiles<F extends PickedFile> = {
  bytes(file: F): Promise<Uint8Array>;
  /** A picture of an image to show while it's in the composer, which `release` frees. */
  preview?(file: F): string;
  release?(url: string): void;
  thumbnail?(url: string): Promise<string | undefined>;
  /** The composer is done with a file: sent, removed, refused, failed, or the composer left. */
  discard?(file: F): void;
};

/**
 * The files a message attaches, staged with core as they're added (10 at most). Its list changes
 * as each is added, before anything renders, so adds in one batch never pass the limit.
 */
export function attachmentTray<F extends PickedFile>(io: () => AttachmentFiles<F>) {
  const { owner } = get();
  const current = () => !!owner && get().owner === owner && !disposed;
  const empty: DraftAttachment[] = [];
  let items: DraftAttachment[] = [];
  let disposed = false;
  const files = new Map<string, F>();
  const listeners = new Set<() => void>();
  const set = (next: DraftAttachment[]) => {
    items = next;
    for (const listener of listeners) listener();
  };
  const fail = (title: string) => host().notice({ tone: "error", title });
  const done = (item: DraftAttachment) => {
    if (item.previewUrl) io().release?.(item.previewUrl);
    const file = files.get(item.key);
    files.delete(item.key);
    if (file) io().discard?.(file);
  };

  const add = async (picked: F[]) => {
    if (!current()) {
      for (const file of picked) io().discard?.(file);
      return;
    }
    const room = Math.max(0, MAX_ATTACHMENTS - items.length);
    if (picked.length > room) {
      fail(`You can attach up to ${MAX_ATTACHMENTS} files per message.`);
      for (const file of picked.slice(room)) io().discard?.(file);
      picked = picked.slice(0, room);
    }
    for (const file of picked) {
      const problem = attachmentProblem(file);
      if (problem) {
        fail(problem);
        io().discard?.(file);
        continue;
      }
      const image = isImage(file);
      const key = crypto.randomUUID();
      const previewUrl = image ? io().preview?.(file) : undefined;
      const name = file.name || (image ? "Pasted image.png" : "Attachment");
      files.set(key, file);
      set([...items, { key, name, kind: image ? "image" : "file", size: file.size, previewUrl }]);
      void (async () => {
        try {
          const bytes = await io().bytes(file);
          if (!current() || !items.some((a) => a.key === key)) return;
          const item = {
            name,
            mime: file.type || "application/octet-stream",
            bytes,
          };
          const [thumb, result] = await Promise.all([
            previewUrl ? io().thumbnail?.(previewUrl) : Promise.resolve(undefined),
            agentApi.stageAttachments([item]),
          ]);
          if (!current() || !items.some((a) => a.key === key)) return;
          const staged = result.attachments[0];
          if (!staged) throw new Error(result.errors[0] ?? `'${name}' could not be attached.`);
          set(items.map((a) => (a.key === key ? { ...a, staged, thumb } : a)));
        } catch (error) {
          const item = items.find((a) => a.key === key);
          if (!current() || !item) return;
          fail(error instanceof Error ? error.message : String(error));
          set(items.filter((a) => a.key !== key));
          done(item);
        }
      })();
    }
  };

  const remove = (key: string) => {
    const item = items.find((a) => a.key === key);
    if (!item) return;
    set(items.filter((a) => a.key !== key));
    done(item);
  };

  const dispose = () => {
    disposed = true;
    const left = items;
    items = [];
    for (const item of left) done(item);
  };

  /** Empties the composer of them for the message, or null (keeping them) while any is still staging. */
  const take = (): { staged: ChatAttachment[]; sent: SentAttachment[] } | null => {
    if (!current()) return null;
    const taken = items;
    if (taken.some((a) => !a.staged)) return null;
    const ready = taken.filter((a) => a.staged);
    set([]);
    for (const item of taken) done(item);
    return {
      staged: ready.map((a) => a.staged!),
      sent: ready.map((a) => ({
        id: a.staged!.id,
        name: a.name,
        kind: a.kind,
        size: a.size,
        thumb: a.thumb,
      })),
    };
  };

  return {
    items: () => (current() ? items : empty),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    add,
    remove,
    take,
    /** The composer left: frees what it still held, and whatever is added after. */
    dispose,
    /** The composer is (back) on screen, as React's strict mode remounts it; returns `dispose`. */
    open: () => {
      disposed = false;
      const off = useChats.subscribe((state) => {
        if (state.owner !== owner && !disposed) {
          dispose();
          for (const listener of listeners) listener();
        }
      });
      return () => {
        off();
        dispose();
      };
    },
  };
}

export function useChatAttachments<F extends PickedFile>(files: AttachmentFiles<F>) {
  const io = useLatest(files);
  const [tray] = useState(() => attachmentTray(() => io.current));
  useEffect(() => tray.open(), [tray]);
  const items = useSyncExternalStore(tray.subscribe, tray.items);
  return {
    items,
    add: tray.add,
    remove: tray.remove,
    take: tray.take,
    staging: items.some((a) => !a.staged),
    count: items.length,
  };
}
