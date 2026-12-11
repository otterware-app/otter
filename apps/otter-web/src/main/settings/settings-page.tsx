import { useLatest } from "@otter/client/use-latest";
import { DEFAULT_SETTINGS } from "@otter/contracts";
import { useCallback, useEffect, useState } from "react";
import { Switch } from "@otter/ui/components/switch";
import { toast } from "@otter/ui/components/toast";
import { mailApi } from "@otter/client/mail/api";
import { AppearancePane } from "./appearance-pane";
import { KeybindingsPane } from "./keybindings-pane";
import { AccountsPane } from "./accounts-pane";
import { MailPane } from "./mail-pane";
import { CalendarPane } from "./calendar-pane";
import { MenuBarSection } from "./menu-bar-section";
import { ProvidersPane } from "./providers-pane";
import { ModulesPane } from "./modules-pane";
import { LabsPane } from "./labs-pane";
import { BrowserSettingsPane } from "../browser/browser-settings";
import { UpdatesSection } from "../updates";
import { searchableSetting, settingsPaneShown } from "./settings-search";
import { settingsPaneModule } from "../modules/registry";
import type { AppModule } from "../modules/types";
import { features } from "../features";
import { osNames } from "../os-names";
import { requestTour, startSetup } from "../onboarding/onboarding";
import { requestProblemReport } from "../support/report-problem";
import { errorReportsAvailable } from "../error-reports";
import { usageAvailable } from "../usage";
import { chooseUsage, useUsageChoice } from "@otter/client/usage";
import { OpenSourceLicensesButton } from "./open-source-licenses";
import { Button } from "@otter/ui/components/button";
import {
  SettingsResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSearchTargetProvider,
  SettingsSection,
} from "@otter/ui/components/settings";
import { type SettingsPane } from "../app-api";

export type SettingsRoute = {
  pane: SettingsPane;
  item?: string;
  target?: string;
};

function GeneralPane() {
  const [launchAtLogin, setLaunchAtLogin] = useState(DEFAULT_SETTINGS.launchAtLogin);
  const [errorReports, setErrorReports] = useState(DEFAULT_SETTINGS.errorReports);
  const usage = useUsageChoice();

  const loadSyncSettings = async () => {
    console.log("[Settings:loadSyncSettings]");
    try {
      const settings = await mailApi.getSyncSettings();
      setLaunchAtLogin(settings.launchAtLogin);
      setErrorReports(settings.errorReports);
    } catch (error) {
      toast.error(`Failed to load sync settings: ${error}`);
    }
  };

  const loadSyncSettingsForEffect = useLatest(loadSyncSettings);
  useEffect(() => {
    void loadSyncSettingsForEffect.current();
    return window.desktopBridge.on(
      "settings:changed",
      () => void loadSyncSettingsForEffect.current(),
    );
  }, [loadSyncSettingsForEffect]);

  const handleLaunchAtLoginChange = async (checked: boolean) => {
    setLaunchAtLogin(checked);
    console.log("[Settings:setLaunchAtLogin]", { checked });
    try {
      await mailApi.setSyncSettings({ launchAtLogin: checked });
    } catch (error) {
      toast.error(`Failed to save launch-at-login setting: ${error}`);
      void loadSyncSettings();
    }
  };

  const handleErrorReportsChange = async (checked: boolean) => {
    setErrorReports(checked);
    try {
      await mailApi.setSyncSettings({ errorReports: checked });
    } catch (error) {
      toast.error(`Failed to change error reports: ${error}`);
      void loadSyncSettings();
    }
  };

  return (
    <SettingsPageContainer title="General">
      {features.launchAtLogin ? (
        <SettingsSection title="Startup">
          <SettingsRow
            {...searchableSetting("launch-at-login")}
            resetAction={
              launchAtLogin !== DEFAULT_SETTINGS.launchAtLogin ? (
                <SettingsResetButton
                  label="launch at login"
                  onClick={() => void handleLaunchAtLoginChange(DEFAULT_SETTINGS.launchAtLogin)}
                />
              ) : null
            }
            description={`Open Otter automatically when you log in to your ${osNames.computer}.`}
            control={
              <Switch
                id="launchAtLogin"
                checked={launchAtLogin}
                onCheckedChange={(checked) => void handleLaunchAtLoginChange(checked)}
              />
            }
          />
        </SettingsSection>
      ) : null}

      {features.menuBar ? <MenuBarSection /> : null}

      <SettingsSection title="Getting started">
        <SettingsRow
          {...searchableSetting("tour")}
          description="A minute's walk through the app, on your own mail."
          control={
            <Button size="sm" onClick={requestTour}>
              Take the tour
            </Button>
          }
        />
        <SettingsRow
          {...searchableSetting("setup")}
          description="Mailboxes, look, notifications, your agent and the keys, one step at a time."
          control={
            <Button size="sm" onClick={() => startSetup()}>
              Run setup again
            </Button>
          }
        />
      </SettingsSection>

      <UpdatesSection />
      <SettingsSection title="Support">
        <SettingsRow
          {...searchableSetting("send-feedback")}
          description="Report a bug or suggest a feature, with optional agent investigation."
          control={
            <Button size="sm" onClick={requestProblemReport}>
              Send feedback
            </Button>
          }
        />
        {errorReportsAvailable ? (
          <SettingsRow
            {...searchableSetting("error-reports")}
            resetAction={
              errorReports !== DEFAULT_SETTINGS.errorReports ? (
                <SettingsResetButton
                  label="error reports"
                  onClick={() => void handleErrorReportsChange(DEFAULT_SETTINGS.errorReports)}
                />
              ) : null
            }
            description="When something fails, tell Otterware what broke, where and for whom: your Otter account, the page you were on and what led to it. Never your mail itself, passwords or sign-in tokens."
            control={
              <Switch
                id="errorReports"
                checked={errorReports}
                onCheckedChange={(checked) => void handleErrorReportsChange(checked)}
              />
            }
          />
        ) : null}
        {usageAvailable ? (
          <SettingsRow
            {...searchableSetting("usage-analytics")}
            description="Count which features you use and how far setup gets, under a random id made on this device, to help improve Otter. Never your mail, addresses, chats or files, and nothing tied to your Otter account. Your choice applies on every device you're signed in to."
            control={
              <Switch
                id="usageAnalytics"
                aria-label="Share anonymous usage"
                checked={usage === true}
                disabled={usage === undefined}
                onCheckedChange={(checked) =>
                  void chooseUsage(checked, "settings").catch((error: unknown) =>
                    toast.error(`Failed to change usage sharing: ${String(error)}`),
                  )
                }
              />
            }
          />
        ) : null}
      </SettingsSection>
      <SettingsSection title="About">
        <SettingsRow
          {...searchableSetting("open-source-licenses")}
          description="What Otter is built on, and the licenses it comes under."
          control={<OpenSourceLicensesButton />}
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

export function SettingsPage({
  route,
  onNavigate,
}: {
  route: SettingsRoute;
  onNavigate: (route: SettingsRoute) => void;
}) {
  const clearTarget = useCallback(
    () => onNavigate({ ...route, target: undefined }),
    [onNavigate, route],
  );
  return (
    <SettingsSearchTargetProvider targetId={route.target ?? null} onTargetHandled={clearTarget}>
      <SettingsPane route={route} />
    </SettingsSearchTargetProvider>
  );
}

/** A module's page that its extension draws (Drive's). */
function ModuleSettingsPane({ module: { manifest, Settings } }: { module: AppModule }) {
  return (
    <SettingsPageContainer title={manifest.title} description={manifest.description}>
      {Settings ? <Settings /> : null}
    </SettingsPageContainer>
  );
}

function SettingsPane({ route }: { route: SettingsRoute }) {
  if (route.pane === "accounts") return <AccountsPane item={route.item} target={route.target} />;
  if (route.pane === "appearance") return <AppearancePane />;
  if (route.pane === "keybindings") return <KeybindingsPane />;
  if (route.pane === "modules") return <ModulesPane />;
  if (route.pane === "labs") return <LabsPane />;
  if (!settingsPaneShown(route.pane)) return <GeneralPane />;
  if (route.pane === "mail") return <MailPane item={route.item} />;
  if (route.pane === "calendar") return <CalendarPane />;
  if (route.pane === "agents") return <ProvidersPane item={route.item} />;
  if (route.pane === "browser") return <BrowserSettingsPane />;
  const module = settingsPaneModule(route.pane);
  return module?.Settings ? <ModuleSettingsPane module={module} /> : <GeneralPane />;
}
