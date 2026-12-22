import { SettingsPageContainer, SettingsSearchTargetProvider } from "@otter/ui/components/settings";
import { useCallback } from "react";
import type { SettingsPane } from "../app-api";
import { CatalogSettings, RetiredModuleSettings } from "../extensions/catalog/settings";
import { useEnabledAppModules } from "../modules/registry";
import { AccountsPane } from "./accounts-pane";
import { AppearancePane } from "./appearance-pane";
import { GeneralPane } from "./general-pane";
import { KeybindingsPane } from "./keybindings-pane";
import { LabsPane } from "./labs-pane";
import { ModulesPane } from "./modules-pane";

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
      <SettingsPane route={route} onSelect={(item) => onNavigate({ pane: route.pane, item })} />
    </SettingsSearchTargetProvider>
  );
}

function SettingsPane({
  route,
  onSelect,
}: {
  route: SettingsRoute;
  onSelect: (item?: string) => void;
}) {
  const modules = useEnabledAppModules();
  if (route.pane === "accounts") return <AccountsPane item={route.item} target={route.target} />;
  if (route.pane === "appearance") return <AppearancePane />;
  if (route.pane === "keybindings") return <KeybindingsPane target={route.target} />;
  if (route.pane === "modules") return <ModulesPane target={route.target} />;
  if (route.pane === "labs") return <LabsPane />;
  if (route.pane === "extensions") return <CatalogSettings item={route.item} onSelect={onSelect} />;
  const module = modules.find((entry) => entry.settingsPane === route.pane);
  if (!module?.Settings)
    return route.pane.startsWith("ext-") ? (
      <RetiredModuleSettings pane={route.pane} />
    ) : (
      <GeneralPane />
    );
  const content = <module.Settings item={route.item} onSelect={onSelect} />;
  return module.workspace ? (
    <SettingsPageContainer title={module.manifest.title} description={module.manifest.description}>
      {content}
    </SettingsPageContainer>
  ) : (
    content
  );
}
