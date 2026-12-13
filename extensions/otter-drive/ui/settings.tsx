import { searchableSetting, useOpenWorkspace } from "@otter/otter-web/extension-kit";
import { toast } from "@otter/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button, IconButton } from "@otter/ui/components/button";
import { Switch } from "@otter/ui/components/switch";

import { SHARED, driveApi, driveLabel, type DriveFolder } from "../shared/api";
import { DriveMark, SharedMark } from "./drive-mark";
import { AgentsSection } from "./agent-settings";
import { DrivePage, NewDriveDialog } from "./drive-settings";
import { errorText, useDriveStatus, useDrives } from "../shared/hooks";
import { SettingsRow, SettingsSection } from "@otter/ui/components/settings";

const KIND_TEXT: Record<DriveFolder["kind"], string> = {
  personal: "Your drive",
  shared: "Shared drive",
  folder: "Shared with you",
};

export function OtterDriveSettingsPane() {
  const status = useDriveStatus();
  const connected = status.data?.connected === true;
  const drives = useDrives(connected);
  const navigate = useNavigate();
  const openWorkspace = useOpenWorkspace();
  const qc = useQueryClient();
  const hidden = new Set(status.data?.hidden ?? []);
  const [page, setPage] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const open = page ? drives.data?.find((d) => d.id === page) : undefined;

  const setShown = async (id: string, shown: boolean) => {
    try {
      await driveApi.setDriveHidden(id, !shown);
      await qc.invalidateQueries({ queryKey: ["otter-drive"] });
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  const driveRow = (
    id: string,
    mark: ReactNode,
    title: string,
    detail: string,
    onOpen?: () => void,
  ) => (
    <SettingsRow
      key={id}
      title={
        <span className="flex items-center gap-2.5">
          {mark}
          {title}
        </span>
      }
      description={detail}
      control={
        <div className="flex items-center gap-2">
          <Switch
            checked={!hidden.has(id)}
            onCheckedChange={(checked: boolean) => void setShown(id, Boolean(checked))}
            aria-label={`${hidden.has(id) ? "Turn on" : "Turn off"} ${title}`}
          />
          {onOpen ? (
            <IconButton label={`${title} settings`} onClick={onOpen}>
              <ChevronRightIcon />
            </IconButton>
          ) : null}
        </div>
      }
    />
  );

  if (connected && open) return <DrivePage drive={open} back={() => setPage(null)} />;

  return (
    <>
      <SettingsSection {...searchableSetting("otter-drive")}>
        <SettingsRow
          title="Otter Drive"
          description={
            status.isError
              ? "Could not read the connection. Try again."
              : !status.data
                ? "Loading…"
                : connected
                  ? "Your Otter account's documents, in Drive beside Mail and Calendar."
                  : "Sign in to Otter to use Otter Drive: it's your Otter account's."
          }
          control={
            connected ? (
              <Button size="sm" onClick={() => openWorkspace("drive")}>
                Open Drive
              </Button>
            ) : status.data ? (
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  void navigate({
                    to: "/settings/$pane/$item",
                    params: { pane: "accounts", item: "otter" },
                  })
                }
              >
                Sign in to Otter
              </Button>
            ) : undefined
          }
        />
      </SettingsSection>
      {connected ? (
        <SettingsSection
          title="Drives"
          description="What Otter can reach on this device. A drive that's off isn't shown in Drive, can't be saved to, and isn't offered to agents."
        >
          {drives.isError ? (
            <SettingsRow
              title="Couldn't load your drives"
              description={errorText(drives.error)}
              control={
                <Button size="sm" onClick={() => void drives.refetch()}>
                  Try again
                </Button>
              }
            />
          ) : !drives.data ? (
            <SettingsRow title="Loading…" />
          ) : (
            <>
              {drives.data.map((d) =>
                driveRow(
                  d.id,
                  <DriveMark folder={d} />,
                  driveLabel(d),
                  KIND_TEXT[d.kind],
                  // A folder shared with you is shared from its own menu, not here.
                  d.kind === "folder" ? undefined : () => setPage(d.id),
                ),
              )}
              {driveRow(
                SHARED,
                <SharedMark />,
                "Shared with me",
                "Documents people shared with you on their own",
              )}
              <SettingsRow
                title="New shared drive"
                description="A drive for a team: its members open everything in it."
                control={
                  <Button size="sm" onClick={() => setCreating(true)}>
                    Create…
                  </Button>
                }
              />
            </>
          )}
        </SettingsSection>
      ) : null}
      {connected ? <AgentsSection /> : null}
      {creating ? (
        <NewDriveDialog
          close={() => setCreating(false)}
          made={(id) => {
            setCreating(false);
            setPage(id);
          }}
        />
      ) : null}
    </>
  );
}
