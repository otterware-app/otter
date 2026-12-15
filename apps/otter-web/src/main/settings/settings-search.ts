import { isLabVisible } from "@otter/client/flags";
import { LAB_FLAGS, type FlagDefinition } from "@otter/contracts/flags";
import type { AppSettingsPane, SettingsPane } from "../app-api";
import { getNavigationStyle, type NavigationStyle } from "../theme/interface-settings";
import { errorReportsAvailable } from "../error-reports";
import { features } from "../features";
import { usageAvailable } from "../usage";
import {
  appPlatform,
  availableExtensions,
  extensionEnabled,
  featureEnabled,
} from "../extensions/registry";
import {
  availableAppModules,
  isModuleSettingsPaneOn,
  settingsPaneModule,
} from "../modules/registry";
import { moduleTerms } from "../modules/directory";
import { normalizeSearchText } from "../search-text";
import {
  labSearchAnchorId,
  moduleSearchAnchorId,
  SEARCH_ITEMS_BY_ID,
  SETTINGS_SEARCH_ITEMS,
  type SettingsSearchItem,
} from "./settings-catalog";

const availableFeatures = {
  ...features,
  errorReports: errorReportsAvailable,
  usage: usageAvailable,
};

const APP_PANE_LABELS: Readonly<Record<AppSettingsPane, string>> = {
  general: "General",
  accounts: "Accounts",
  appearance: "Appearance",
  keybindings: "Keybindings",
  modules: "Modules",
  extensions: "Extensions",
  labs: "Labs",
};

export type SettingsResult = SettingsSearchItem & { page?: boolean; source?: string };

const isAppPane = (pane: SettingsPane): pane is AppSettingsPane =>
  Object.hasOwn(APP_PANE_LABELS, pane);

/** A pane's name: Settings' own, or its module's title. */
export function settingsPaneLabel(pane: SettingsPane): string {
  return isAppPane(pane)
    ? APP_PANE_LABELS[pane]
    : (settingsPaneModule(pane)?.manifest.title ?? pane);
}

/** Whether Settings has the pane now: its own always, a module's while the module is on. */
export function settingsPaneShown(pane: SettingsPane): boolean {
  return isAppPane(pane) || isModuleSettingsPaneOn(pane);
}

export function labApplies(flag: FlagDefinition, navigation: NavigationStyle): boolean {
  if (flag.id === "sidebar:compact-rail" && navigation === "menu") return false;
  return !flag.platforms || flag.platforms.includes(appPlatform());
}

function labSearchItems(): SettingsSearchItem[] {
  return LAB_FLAGS.filter(
    (flag) => isLabVisible(flag) && labApplies(flag, getNavigationStyle()),
  ).map((flag) => ({
    id: labSearchAnchorId(flag.id),
    title: flag.title,
    pane: "labs",
    searchTerms: [flag.description, flag.stage, "labs experimental"],
  }));
}

function moduleSearchItems(): SettingsResult[] {
  return availableAppModules().map((module) => ({
    id: moduleSearchAnchorId(module.id),
    title: module.manifest.title,
    pane: "modules",
    source: module.owner.permissions ? module.owner.id : undefined,
    searchTerms: [...moduleTerms(module), "module sidebar rail"],
  }));
}

function extensionSearchItems(): SettingsResult[] {
  return availableExtensions().flatMap(({ manifest, mailFeatures = [] }) => {
    const existing = SEARCH_ITEMS_BY_ID.get(manifest.id);
    const enabled = extensionEnabled(manifest.id);
    const settings =
      manifest.contributes.settings ??
      (manifest.permissions ? [{ id: "extensions", title: manifest.name }] : []);
    const items: SettingsResult[] = settings
      .filter(
        ({ id }) =>
          (enabled || id === "accounts") &&
          id !== existing?.pane &&
          !(id === "mail" && mailFeatures.some((feature) => feature.id === manifest.id)),
      )
      .map(({ id: pane, title }) => ({
        id: settings.length === 1 ? `extension-${manifest.id}` : `extension-${manifest.id}-${pane}`,
        title,
        pane,
        page: true,
        source: manifest.permissions ? manifest.id : undefined,
        ...(pane === "accounts" || pane === "extensions" ? { item: manifest.id } : {}),
        searchTerms: [manifest.id, manifest.name, `${manifest.description} extension`],
      }));
    if (mailFeatures.length && enabled) {
      for (const { id, name, description, keywords } of mailFeatures) {
        items.push({
          id,
          title: name,
          pane: "mail",
          searchTerms: [description, keywords ?? "", "mail features"],
        });
      }
    }
    return items;
  });
}

export function searchSettings(
  query: string,
  items?: ReadonlyArray<SettingsSearchItem>,
): ReadonlyArray<SettingsResult> {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) return [];
  const queryTokens = normalizedQuery.split(" ");

  const candidates: readonly SettingsResult[] = items ?? [
    ...SETTINGS_SEARCH_ITEMS,
    ...moduleSearchItems(),
    ...labSearchItems(),
    ...extensionSearchItems(),
  ];
  return candidates
    .flatMap((item, index) => {
      if (item.available === false || (item.requires && !availableFeatures[item.requires]))
        return [];
      if (item.mailFeature && !featureEnabled(item.mailFeature)) return [];
      if (!settingsPaneShown(item.pane)) return [];
      const title = normalizeSearchText(item.title);
      const fields = [
        title,
        normalizeSearchText(settingsPaneLabel(item.pane)),
        ...(item.searchTerms ?? []).map(normalizeSearchText),
      ];
      if (!queryTokens.every((token) => fields.some((field) => field.includes(token)))) return [];

      const exactPhraseField = fields.findIndex((field) => field.includes(normalizedQuery));
      const rank =
        title === normalizedQuery
          ? 5
          : title.startsWith(normalizedQuery)
            ? 4
            : title.includes(normalizedQuery)
              ? 3
              : queryTokens.every((token) => title.includes(token))
                ? 2
                : exactPhraseField >= 0
                  ? 1
                  : 0;
      return [{ item, index, rank }];
    })
    .toSorted(
      (left, right) =>
        Number(left.item.secondary ?? false) - Number(right.item.secondary ?? false) ||
        right.rank - left.rank ||
        left.index - right.index,
    )
    .map(({ item }) => item);
}
