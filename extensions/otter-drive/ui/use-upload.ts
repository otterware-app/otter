import type { WorkspaceProps } from "@otter/otter-web/extension-kit";
import { toast } from "@otter/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type DragEvent } from "react";

import { driveApi, type DriveArtifact } from "../shared/api";
import { errorText } from "../shared/hooks";

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () =>
      resolve(String(reader.result).replace(/^data:[^,]*,/, "")),
    );
    reader.addEventListener("error", () => reject(new Error(`Couldn't read ${file.name}.`)));
    reader.readAsDataURL(file);
  });
}

export function useUpload(folderId: string | undefined, go: WorkspaceProps["go"]) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const finish = async (run: (folderId: string) => Promise<DriveArtifact[]>) => {
    if (!folderId) return;
    setBusy(true);
    try {
      const done = await run(folderId);
      if (!done.length) return;
      await qc.invalidateQueries({ queryKey: ["otter-drive", "artifacts"] });
      toast.success(
        done.length === 1 ? `Uploaded “${done[0]!.title}”` : `Uploaded ${done.length} documents`,
      );
      if (done.length === 1) go({ item: done[0]!.id });
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return {
    busy,
    pick: () => void finish(driveApi.uploadPicked),
    files: (files: File[]) =>
      void finish(async (id) => {
        const done: DriveArtifact[] = [];
        for (const file of files) {
          if (file.size > 100 * 1024 * 1024) throw new Error(`${file.name} is over 100 MB.`);
          done.push(
            await driveApi.uploadBytes(id, {
              name: file.name,
              type: file.type,
              base64: await readBase64(file),
            }),
          );
        }
        return done;
      }),
  };
}

export function useDropUpload(enabled: boolean, onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const hasFiles = (e: DragEvent) => enabled && e.dataTransfer.types.includes("Files");
  return {
    over,
    handlers: {
      onDragEnter: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        depth.current++;
        setOver(true);
      },
      onDragLeave: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        if (--depth.current <= 0) setOver(false);
      },
      onDragOver: (e: DragEvent) => {
        if (hasFiles(e)) e.preventDefault();
      },
      onDrop: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        const files = [...e.dataTransfer.files];
        if (files.length) onFiles(files);
      },
    },
  };
}
