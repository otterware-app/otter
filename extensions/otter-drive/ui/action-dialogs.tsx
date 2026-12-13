import { useState } from "react";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";

import { driveApi } from "../shared/api";
import { folderDestinations, folderTitle } from "../shared/documents";
import { useActionDialog, useDriveAction, useFolderList, type DialogRequest } from "./actions";

export function DriveActionDialogs() {
  const { request, close } = useActionDialog();
  if (!request) return null;
  switch (request.type) {
    case "newFolder":
    case "renameFolder":
      return (
        <FolderNameDialog
          key={
            request.type === "newFolder"
              ? `new:${request.parent.id}`
              : `rename:${request.folder.id}`
          }
          request={request}
          close={close}
        />
      );
    case "moveFolder":
      return <MoveFolderDialog key={request.folder.id} request={request} close={close} />;
    case "deleteFolder":
      return <DeleteFolderDialog key={request.folder.id} request={request} close={close} />;
    case "deleteDocument":
      return <DeleteDocumentDialog key={request.artifact.id} request={request} close={close} />;
  }
}

function usePending(close: () => void) {
  const run = useDriveAction();
  const [pending, setPending] = useState(false);
  return {
    pending,
    submit: async (action: () => Promise<unknown>, done?: string) => {
      setPending(true);
      const ok = await run(action, done);
      setPending(false);
      if (ok) close();
      return ok;
    },
  };
}

function FolderNameDialog({
  request,
  close,
}: {
  request: Extract<DialogRequest, { type: "newFolder" | "renameFolder" }>;
  close: () => void;
}) {
  const { pending, submit } = usePending(close);
  const creating = request.type === "newFolder";
  const initial = creating ? "" : request.folder.name;
  const [name, setName] = useState(initial);
  const clean = name.trim();
  const confirm = creating ? "Create" : "Rename";

  async function save() {
    if (creating) {
      await submit(async () => {
        const made = await driveApi.createFolder(request.parent.id, clean);
        request.onCreated?.(made.id);
      }, `Created “${clean}”`);
    } else {
      await submit(() => driveApi.updateFolder(request.folder.id, { name: clean }));
    }
  }

  return (
    <Dialog
      open
      title={creating ? `New folder in ${folderTitle(request.parent)}` : "Rename folder"}
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={pending ? `${confirm}…` : confirm}
      confirmDisabled={!clean || clean === initial.trim() || pending}
      onConfirm={save}
    >
      <Field label="Name" orientation="vertical">
        <Input
          autoFocus
          value={name}
          maxLength={80}
          disabled={pending}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
    </Dialog>
  );
}

function MoveFolderDialog({
  request,
  close,
}: {
  request: Extract<DialogRequest, { type: "moveFolder" }>;
  close: () => void;
}) {
  const { pending, submit } = usePending(close);
  const list = useFolderList();
  const { folder } = request;
  const options = folderDestinations(list, folder);
  const [to, setTo] = useState<string | null>(null);
  const picked = options.find((o) => o.id === to);
  return (
    <Dialog
      open
      title={`Move “${folder.name}”`}
      description="Everything inside moves with it."
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={pending ? "Moving…" : "Move"}
      confirmDisabled={!picked || pending}
      onConfirm={() => {
        if (picked)
          void submit(
            () => driveApi.updateFolder(folder.id, { parentId: picked.id }),
            `Moved to ${picked.path}`,
          );
      }}
    >
      <Field label="Into" orientation="vertical">
        <Select
          value={to}
          items={options.map((o) => ({ value: o.id, label: o.path }))}
          onValueChange={setTo}
        >
          <SelectTrigger aria-label="Into">
            <SelectValue placeholder="Choose a folder" />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.path}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </Dialog>
  );
}

function DeleteFolderDialog({
  request,
  close,
}: {
  request: Extract<DialogRequest, { type: "deleteFolder" }>;
  close: () => void;
}) {
  const { pending, submit } = usePending(close);
  return (
    <Dialog
      open
      title={`Delete “${request.folder.name}”?`}
      description="Only an empty folder can be deleted: move or archive what's in it first."
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={pending ? "Deleting…" : "Delete"}
      confirmVariant="destructive"
      confirmDisabled={pending}
      onConfirm={() =>
        void submit(() => driveApi.deleteFolder(request.folder.id), "Folder deleted")
      }
    />
  );
}

function DeleteDocumentDialog({
  request,
  close,
}: {
  request: Extract<DialogRequest, { type: "deleteDocument" }>;
  close: () => void;
}) {
  const { pending, submit } = usePending(close);
  const { artifact: a } = request;
  return (
    <Dialog
      open
      title={`Delete “${a.title}” permanently?`}
      description="Every version is deleted, and its links stop working. This can't be undone."
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={pending ? "Deleting…" : "Delete permanently"}
      confirmVariant="destructive"
      confirmDisabled={pending}
      onConfirm={() =>
        void submit(
          () => driveApi.deletePermanently(a.id, request.folderId),
          `Deleted “${a.title}”`,
        ).then((ok) => ok && request.onGone?.())
      }
    />
  );
}
