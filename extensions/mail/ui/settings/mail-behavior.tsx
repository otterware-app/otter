import { settingsApi } from "@otter/client/settings";
import { listen } from "@otter/client/bridge";
import { useEffect, useState } from "react";
import { DEFAULT_SETTINGS } from "@otter/contracts";
import {
  getAdvanceDirection,
  setAdvanceDirection as persistAdvanceDirection,
  type AdvanceDirection,
} from "../../client/advance-direction";
import type { NotificationsMode, SettingsPatch, SyncSettings } from "@otter/contracts/settings";
import {
  MARK_READ_DELAY,
  OPEN_MESSAGES_WITH_ARROWS,
  setInterfaceSetting,
  setInterfaceToggle,
  useInterfaceSetting,
  useInterfaceToggle,
} from "@otter/otter-web/extension-kit/theme/interface-settings";
import { useLatest } from "@otter/client/use-latest";
import {
  SettingsResetButton,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { toast } from "@otter/ui/components/toast";
import { features } from "@otter/otter-web/extension-kit/features";
import { osNames } from "@otter/otter-web/extension-kit/os-names";
import { appApi, type MailApp } from "@otter/otter-web/extension-kit/app-api";
import { SettingSlider } from "@otter/otter-web/extension-kit/settings/appearance-controls";
import { searchableSetting } from "@otter/otter-web/extension-kit/settings/settings-catalog";

const NOTIFICATIONS_OPTIONS: { value: NotificationsMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "inbox", label: "Inbox only" },
  { value: "all", label: "All new mail" },
];

const SYNC_INTERVAL_OPTIONS = [
  { value: 0, label: "Manually" },
  { value: 15, label: "Every 15 seconds" },
  { value: 30, label: "Every 30 seconds" },
  { value: 60, label: "Every minute" },
  { value: 300, label: "Every 5 minutes" },
  { value: 900, label: "Every 15 minutes" },
].map((o) => ({ value: String(o.value), label: o.label }));

const ADVANCE_DIRECTION_OPTIONS: { value: AdvanceDirection; label: string }[] = [
  { value: "next", label: "Next message" },
  { value: "previous", label: "Previous message" },
  { value: "none", label: "Don't select another message" },
];

/** How mail is checked, announced and read: the settings of core's that are Mail's. */
export function MailBehavior() {
  const [settings, setSettings] = useState<SyncSettings | null>(null);
  const [advanceDirection, setAdvanceDirectionState] = useState(getAdvanceDirection);
  const openMessagesWithArrows = useInterfaceToggle(OPEN_MESSAGES_WITH_ARROWS);
  const markReadDelay = useInterfaceSetting(MARK_READ_DELAY);

  const load = () =>
    void settingsApi.get().then(setSettings, (error: unknown) => {
      toast.error(`Failed to load mail settings: ${String(error)}`);
    });
  const loadForEffect = useLatest(load);
  useEffect(() => {
    loadForEffect.current();
    const off = listen("settings:changed", () => loadForEffect.current());
    const onStorage = () => setAdvanceDirectionState(getAdvanceDirection());
    window.addEventListener("storage", onStorage);
    return () => {
      off();
      window.removeEventListener("storage", onStorage);
    };
  }, [loadForEffect]);

  const save = (patch: SettingsPatch) => {
    console.log("[Settings:setMailSettings]", patch);
    setSettings((current) => (current ? { ...current, ...patch } : current));
    void settingsApi.set(patch).catch((error: unknown) => {
      toast.error(`Failed to save: ${String(error)}`);
      load();
    });
  };
  const setAdvanceDirection = (value: string) => {
    const direction = value as AdvanceDirection;
    console.log("[Settings:setAdvanceDirection]", { direction });
    setAdvanceDirectionState(direction);
    persistAdvanceDirection(direction);
  };

  return (
    <>
      <SettingsSection title="New mail">
        <SettingsRow
          {...searchableSetting("sync-interval")}
          resetAction={
            settings && settings.syncIntervalSeconds !== DEFAULT_SETTINGS.syncIntervalSeconds ? (
              <SettingsResetButton
                label="check for new mail"
                onClick={() => save({ syncIntervalSeconds: DEFAULT_SETTINGS.syncIntervalSeconds })}
              />
            ) : null
          }
          description="Sync runs in the background at this cadence."
          control={
            <SettingsSelect
              value={settings ? String(settings.syncIntervalSeconds) : undefined}
              onValueChange={(v) => save({ syncIntervalSeconds: Number(v) })}
              options={SYNC_INTERVAL_OPTIONS}
              ariaLabel="Check for new mail"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("notifications")}
          resetAction={
            settings && settings.notificationsMode !== DEFAULT_SETTINGS.notificationsMode ? (
              <SettingsResetButton
                label="notifications"
                onClick={() => save({ notificationsMode: DEFAULT_SETTINGS.notificationsMode })}
              />
            ) : null
          }
          description="Notify about new mail found by background sync."
          control={
            <SettingsSelect
              value={settings?.notificationsMode}
              onValueChange={(v) => save({ notificationsMode: v as NotificationsMode })}
              options={NOTIFICATIONS_OPTIONS}
              ariaLabel="Notifications"
            />
          }
        />
        {features.dockBadge ? (
          <SettingsRow
            {...searchableSetting("dock-badge")}
            resetAction={
              settings && settings.dockBadgeEnabled !== DEFAULT_SETTINGS.dockBadgeEnabled ? (
                <SettingsResetButton
                  label="dock badge"
                  onClick={() => save({ dockBadgeEnabled: DEFAULT_SETTINGS.dockBadgeEnabled })}
                />
              ) : null
            }
            description="A badge with the number of unread messages in your inboxes."
            control={
              <Switch
                checked={settings?.dockBadgeEnabled ?? DEFAULT_SETTINGS.dockBadgeEnabled}
                onCheckedChange={(checked) => save({ dockBadgeEnabled: checked })}
                aria-label="Show unread count on Dock icon"
              />
            }
          />
        ) : null}
      </SettingsSection>

      <SettingsSection title="Reading">
        <SettingsRow
          {...searchableSetting("advance-direction")}
          resetAction={
            advanceDirection !== "next" ? (
              <SettingsResetButton
                label="after archive, delete, or move"
                onClick={() => setAdvanceDirection("next")}
              />
            ) : null
          }
          description="Which message to select next in the list."
          control={
            <SettingsSelect
              value={advanceDirection}
              onValueChange={setAdvanceDirection}
              options={ADVANCE_DIRECTION_OPTIONS}
              ariaLabel="After archive, delete, or move"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("open-messages-with-arrows")}
          resetAction={
            openMessagesWithArrows !== OPEN_MESSAGES_WITH_ARROWS.defaultValue ? (
              <SettingsResetButton
                label="open messages with arrow keys"
                onClick={() =>
                  setInterfaceToggle(
                    OPEN_MESSAGES_WITH_ARROWS,
                    OPEN_MESSAGES_WITH_ARROWS.defaultValue,
                  )
                }
              />
            ) : null
          }
          description="When no email is open, arrows and J/K open messages as you browse. Turn off to highlight rows, then press Enter or click to open."
          control={
            <Switch
              aria-label="Open messages with arrow keys"
              checked={openMessagesWithArrows}
              onCheckedChange={(value) => setInterfaceToggle(OPEN_MESSAGES_WITH_ARROWS, value)}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("mark-read-delay")}
          description="How long to wait before marking an email read when browsing with the keyboard. Clicking or pressing Enter marks it read immediately."
          control={
            <div className="w-full sm:w-52">
              <SettingSlider
                id="mark-read-delay-slider"
                label="Mark as read delay"
                value={markReadDelay}
                valueLabel={`${markReadDelay / 1000} s`}
                min={MARK_READ_DELAY.min}
                max={MARK_READ_DELAY.max}
                step={MARK_READ_DELAY.step}
                onChange={(value) => setInterfaceSetting(MARK_READ_DELAY, value)}
              />
            </div>
          }
          resetAction={
            markReadDelay !== MARK_READ_DELAY.defaultValue ? (
              <SettingsResetButton
                label="mark as read delay"
                onClick={() => setInterfaceSetting(MARK_READ_DELAY, MARK_READ_DELAY.defaultValue)}
              />
            ) : null
          }
        />
      </SettingsSection>

      {features.defaultMailApp ? <DefaultMailAppSection /> : null}
    </>
  );
}

function DefaultMailAppSection() {
  const [apps, setApps] = useState<MailApp[] | null>(null);
  const [defaultId, setDefaultId] = useState<string | null>(null);
  const load = () =>
    void appApi.listMailApps().then(
      (result) => {
        setApps(result.apps);
        setDefaultId(result.defaultId);
      },
      (error: unknown) => console.log("[Settings:listMailApps] failed", { error: String(error) }),
    );
  const loadForEffect = useLatest(load);
  useEffect(() => loadForEffect.current(), [loadForEffect]);
  const choose = (id: string) => {
    setDefaultId(id);
    console.log("[Settings:setDefaultMailApp]", { id });
    void appApi
      .setDefaultMailApp(id)
      .catch((error: unknown) => toast.error(`Failed to change default mail app: ${String(error)}`))
      // macOS may still put a consent dialog in the way: read back what it chose.
      .finally(load);
  };
  return (
    <SettingsSection title="System">
      <SettingsRow
        {...searchableSetting("default-mail-app")}
        description={`Which app opens mailto: links across ${osNames.system}.`}
        control={
          <SettingsSelect
            value={defaultId ?? undefined}
            onValueChange={choose}
            options={(apps ?? []).map((app) => ({ value: app.id, label: app.name }))}
            placeholder={apps ? "None" : undefined}
            ariaLabel="Default email app"
          />
        }
      />
    </SettingsSection>
  );
}
