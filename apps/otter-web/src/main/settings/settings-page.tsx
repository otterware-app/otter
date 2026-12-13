import { SettingsPageContainer, SettingsSearchTargetProvider } from "@otter/ui/components/settings";
import { useCallback } from "react";
import type { SettingsPane } from "../app-api";
import { BrowserSettingsPane } from "../browser/browser-settings";
import { settingsPaneModule } from "../modules/registry";
import type { AppModule } from "../modules/types";
import { AccountsPane } from "./accounts-pane";
import { AgentsPane } from "./agents-pane";
import { AppearancePane } from "./appearance-pane";
import { CalendarPane } from "./calendar-pane";
import { GeneralPane } from "./general-pane";
import { KeybindingsPane } from "./keybindings-pane";
import { LabsPane } from "./labs-pane";
import { MailPane } from "./mail-pane";
import { ModulesPane } from "./modules-pane";
import { settingsPaneShown } from "./settings-search";

export type SettingsRoute = {
  pane: SettingsPane;
  item?: string;
  target?: string;
};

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
  if (route.pane === "agents") return <AgentsPane item={route.item} />;
  if (route.pane === "browser") return <BrowserSettingsPane />;
  const module = settingsPaneModule(route.pane);
  return module?.Settings ? <ModuleSettingsPane module={module} /> : <GeneralPane />;
}
