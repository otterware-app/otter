import { toast } from "@otter/ui/components/toast";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeftIcon } from "lucide-react";
import { useState } from "react";
import { Button, IconButton } from "@otter/ui/components/button";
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

import { driveApi, driveLabel, type DriveFolder } from "../shared/api";
import { DriveMark } from "./drive-mark";
import { errorText, useRefresh } from "../shared/hooks";
import { share } from "./share";
import { StorageSection } from "./storage-settings";
import { SettingsRow, SettingsSection } from "@otter/ui/components/settings";

export function DrivePage({ drive, back }: { drive: DriveFolder; back: () => void }) {
  const refresh = useRefresh();
  const owner = drive.role === "owner";
  const shared = drive.kind === "shared";
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? drive.name;
  const [dialog, setDialog] = useState<"transfer" | "delete" | null>(null);
  const rename = async () => {
    const clean = draft?.trim();
    if (!clean || clean === drive.name) return setDraft(null);
    try {
      await driveApi.renameDrive(drive.id, clean);
      await refresh();
      toast.success("Renamed");
    } catch (error) {
      toast.error(errorText(error));
    }
    setDraft(null);
  };

  return (
    <>
      <SettingsSection
        title={
          <span className="flex items-center gap-2">
            <IconButton
              label="Back to Otter Drive"
              size="icon-xs"
              onClick={back}
              className="-ms-1 rounded-md"
            >
              <ChevronLeftIcon className="size-4" />
            </IconButton>
            <DriveMark folder={drive} />
            {driveLabel(drive)}
          </span>
        }
        description={
          shared
            ? "A shared drive: its members open every folder and document in it."
            : "Your own drive. Share its folders and documents with people."
        }
      >
        <SettingsRow
          title="Name"
          description={
            !shared
              ? "My Drive is always called My Drive."
              : owner
                ? "Everyone in the drive sees this name."
                : "Only the drive's owner renames it."
          }
          control={
            shared && owner ? (
              <Input
                aria-label="Drive name"
                className="w-56"
                value={name}
                maxLength={80}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => void rename()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
              />
            ) : undefined
          }
        />
        <SettingsRow
          title="Your access"
          description={
            owner
              ? shared
                ? "You own it: you manage its members, storage and name."
                : "It's yours: you manage its storage."
              : drive.role === "editor"
                ? "You're an editor: you add, change and share what's in it."
                : "You're a viewer: you open and download what's in it."
          }
        />
        {shared ? (
          <SettingsRow
            title="Members"
            description="People in the drive open everything in it; editors also change it."
            control={
              <Button
                size="sm"
                onClick={() => share({ type: "folder", id: drive.id, name: drive.name })}
              >
                {owner ? "Manage members…" : "See members"}
              </Button>
            }
          />
        ) : null}
      </SettingsSection>

      {owner ? <StorageSection drive={drive} /> : null}

      {shared && owner ? (
        <SettingsSection title="Ownership">
          <SettingsRow
            title="Transfer ownership"
            description="Give the drive to one of its members. You stay on as an editor."
            control={
              <Button size="sm" onClick={() => setDialog("transfer")}>
                Transfer…
              </Button>
            }
          />
          <SettingsRow
            title="Delete this shared drive"
            description="Its members lose it. It must be empty first."
            control={
              <Button size="sm" variant="destructive" onClick={() => setDialog("delete")}>
                Delete drive…
              </Button>
            }
          />
        </SettingsSection>
      ) : null}

      {dialog === "transfer" ? (
        <TransferDialog drive={drive} close={() => setDialog(null)} done={back} />
      ) : null}
      {dialog === "delete" ? (
        <Dialog
          open
          title={`Delete “${drive.name}”?`}
          description="Its members lose access. Only an empty drive can be deleted."
          onOpenChange={(open) => !open && setDialog(null)}
          confirmLabel="Delete drive"
          confirmVariant="destructive"
          onConfirm={async () => {
            try {
              await driveApi.deleteDrive(drive.id);
            } catch (error) {
              toast.error(errorText(error));
              throw error;
            }
            await refresh();
            toast.success(`Deleted “${drive.name}”`);
            back();
          }}
        />
      ) : null}
    </>
  );
}

function TransferDialog({
  drive,
  close,
  done,
}: {
  drive: DriveFolder;
  close: () => void;
  done: () => void;
}) {
  const refresh = useRefresh();
  const members = useQuery({
    queryKey: ["otter-drive", "members", drive.id],
    queryFn: () => driveApi.driveMembers(drive.id),
    retry: false,
  });
  // Only someone who has signed in to Drive can own it.
  const eligible = (members.data ?? []).flatMap(({ id, userId, email }) =>
    userId ? [{ id, userId, email }] : [],
  );
  const [to, setTo] = useState<string | null>(null);
  const picked = eligible.find((m) => m.userId === to);
  return (
    <Dialog
      open
      title={`Transfer “${drive.name}”`}
      description="The new owner manages its members, storage and name. You stay on as an editor."
      onOpenChange={(open) => !open && close()}
      confirmLabel="Transfer"
      confirmDisabled={!picked}
      onConfirm={async () => {
        if (!picked) return;
        try {
          await driveApi.transferDrive(drive.id, picked.userId);
        } catch (error) {
          toast.error(errorText(error));
          throw error;
        }
        await refresh();
        toast.success(`${picked.email} owns “${drive.name}” now`);
        done();
      }}
    >
      {members.error ? (
        <p className="text-sm text-destructive-foreground">{errorText(members.error)}</p>
      ) : members.data && !eligible.length ? (
        <p className="text-sm text-muted-foreground">
          Add a member first: only someone who has signed in to Otter Drive can own it.
        </p>
      ) : (
        <Field label="New owner" orientation="vertical">
          <Select
            value={to}
            items={eligible.map((m) => ({ value: m.userId, label: m.email }))}
            onValueChange={setTo}
          >
            <SelectTrigger aria-label="New owner">
              <SelectValue placeholder={members.data ? "Choose a member" : "Loading…"} />
            </SelectTrigger>
            <SelectContent>
              {eligible.map((m) => (
                <SelectItem key={m.id} value={m.userId}>
                  {m.email}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
    </Dialog>
  );
}

export function NewDriveDialog({ close, made }: { close: () => void; made: (id: string) => void }) {
  const refresh = useRefresh();
  const [name, setName] = useState("");
  return (
    <Dialog
      open
      title="New shared drive"
      description="A drive you share with a team: its members open everything in it."
      onOpenChange={(open) => !open && close()}
      confirmLabel="Create"
      confirmDisabled={!name.trim()}
      onConfirm={async () => {
        try {
          const drive = await driveApi.createDrive(name.trim());
          await refresh();
          toast.success(`Created “${name.trim()}”`);
          made(drive.id);
        } catch (error) {
          toast.error(errorText(error));
          throw error;
        }
      }}
    >
      <Field label="Name" orientation="vertical">
        <Input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
    </Dialog>
  );
}
