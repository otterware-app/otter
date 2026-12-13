import { settingsApi } from "@otter/client/settings";
import {
  getAdvanceDirection,
  setAdvanceDirection,
  type AdvanceDirection,
} from "@otter/extension-mail/client/advance-direction";
import type { NotificationsMode } from "@otter/contracts/settings";
import { PickerRow } from "@otter/ui-native/components/picker-row";
import {
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestPermissionsAsync } from "expo-notifications";
import { useRouter } from "expo-router";

import { fake } from "../core.ts";
import { mailFailure } from "@otter/extension-mail/mobile/mail-actions";
import { useMailboxes } from "@otter/extension-mail/mobile/mailboxes";
import {
  effectiveLanguages,
  languageName,
  useTranslationSettings,
  useUpdateTranslationSettings,
} from "@otter/extension-mail/mobile/translation";
import { mailSettingsKey } from "../notifications/use-mail-notifications.ts";
import { usePreference } from "./preferences.ts";

const advance: { value: AdvanceDirection; label: string }[] = [
  { value: "next", label: "Next message" },
  { value: "previous", label: "Previous message" },
  { value: "none", label: "Back to the list" },
];

const notifications: { value: NotificationsMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "inbox", label: "Inbox only" },
  { value: "all", label: "All new mail" },
];

/** Settings › Mail, as the Mac's Mail pane: the mailboxes, new mail, reading, translation (how mail looks is in Appearance). */
export function MailSettingsScreen() {
  const { mailboxes } = useMailboxes();
  const router = useRouter();
  const queries = useQueryClient();
  usePreference("gmail:advance-direction");
  const settings = useQuery({ queryKey: mailSettingsKey, queryFn: settingsApi.get });
  const translation = useTranslationSettings().data;
  const updateTranslation = useUpdateTranslationSettings();
  const read = effectiveLanguages(translation).map(languageName);
  const update = useMutation({
    mutationFn: (mode: NotificationsMode) => settingsApi.set({ notificationsMode: mode }),
    onSuccess: (data) => {
      queries.setQueryData(mailSettingsKey, data);
      if (data.notificationsMode !== "off") void requestPermissionsAsync().catch(mailFailure);
    },
    onError: mailFailure,
  });
  return (
    <SettingsPage>
      <SettingsSection>
        <SettingsRow
          icon="tray.2"
          title="Mailboxes"
          value={`${mailboxes.filter(({ enabled }) => enabled).length} on`}
          onPress={() => router.push("/settings/mailboxes")}
        />
      </SettingsSection>
      <SettingsSection
        title="New mail"
        footer={fake ? undefined : "For alerts while the app is closed, connect each mailbox."}
      >
        {settings.data && (
          <PickerRow
            icon="bell"
            title="Notifications"
            value={settings.data.notificationsMode}
            options={notifications}
            onChange={(choice) => update.mutate(choice)}
          />
        )}
        {!fake && (
          <SettingsRow
            icon="bell.badge"
            title="Background notifications"
            onPress={() => router.push("/settings/mailboxes")}
          />
        )}
      </SettingsSection>
      <SettingsSection title="Reading">
        <PickerRow
          icon="arrow.turn.down.right"
          title="After archive"
          value={getAdvanceDirection()}
          options={advance}
          onChange={setAdvanceDirection}
        />
      </SettingsSection>
      <SettingsSection title="Translation" footer="On this iPhone, with Apple Translation.">
        <SettingsRow
          icon="character.bubble"
          title="Languages I read"
          value={read.length > 2 ? `${read[0]} +${read.length - 1}` : read.join(", ")}
          onPress={() => router.push("/settings/languages")}
        />
        <SettingsSwitchRow
          icon="translate"
          title="Translate automatically"
          value={translation?.autoTranslate ?? false}
          onValueChange={(autoTranslate) => updateTranslation.mutate({ autoTranslate })}
        />
      </SettingsSection>
    </SettingsPage>
  );
}
