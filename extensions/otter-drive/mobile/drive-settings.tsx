import { host } from "@otter/client/host";
import { SHARED, driveApi, driveLabel } from "@otter/extension-otter-drive/shared/api";
import { errorText, useDriveStatus, useDrives } from "@otter/extension-otter-drive/shared/hooks";
import {
  SettingsButton,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { useQueryClient } from "@tanstack/react-query";
import { Stack, router } from "expo-router";

import { DriveMark, SharedMark } from "./drive-mark.tsx";

const KIND_TEXT = { personal: "Your drive", shared: "Shared drive", folder: "Shared with you" };

/** The Settings row: Otter Drive's page. */
export function DriveSettingsRow() {
  return (
    <SettingsRow
      title="Drive"
      icon="externaldrive"
      onPress={() => router.push("/settings/drive")}
    />
  );
}

/** Otter Drive's page (the web's Settings pane): which of your Otter account's drives this iPhone reaches. */
export function DriveSettingsScreen() {
  const status = useDriveStatus();
  const drives = useDrives(status.data?.connected === true);
  const qc = useQueryClient();
  const hidden = new Set(status.data?.hidden ?? []);

  const setShown = async (id: string, shown: boolean) => {
    try {
      await driveApi.setDriveHidden(id, !shown);
      await qc.invalidateQueries({ queryKey: ["otter-drive"] });
    } catch (error) {
      host().notice({ tone: "error", title: errorText(error) });
    }
  };

  return (
    <>
      <Stack.Screen options={{ title: "Otter Drive" }} />
      <SettingsPage>
        <SettingsSection
          title="Drives"
          footer="Drives that are off are hidden here and from your agents."
        >
          {drives.isError ? (
            <SettingsButton
              title="Couldn't load your drives. Try again"
              onPress={() => void drives.refetch()}
            />
          ) : !drives.data ? (
            <SettingsRow title="Loading…" />
          ) : (
            [
              ...drives.data.map((d) => (
                <SettingsSwitchRow
                  key={d.id}
                  icon={<DriveMark folder={d} size={20} />}
                  title={driveLabel(d)}
                  description={KIND_TEXT[d.kind]}
                  value={!hidden.has(d.id)}
                  onValueChange={(on) => void setShown(d.id, on)}
                />
              )),
              <SettingsSwitchRow
                key={SHARED}
                icon={<SharedMark size={20} />}
                title="Shared with me"
                description="Documents shared with you"
                value={!hidden.has(SHARED)}
                onValueChange={(on) => void setShown(SHARED, on)}
              />,
            ]
          )}
        </SettingsSection>
      </SettingsPage>
    </>
  );
}
