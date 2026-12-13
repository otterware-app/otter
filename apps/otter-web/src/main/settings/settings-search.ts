import { isLabVisible } from "@otter/client/flags";
import type { ExtensionCategory } from "@otter/contracts/extensions";
import { LAB_FLAGS, type FlagDefinition } from "@otter/contracts/flags";
import type { AppSettingsPane, SettingsPane } from "../app-api";
import { errorReportsAvailable } from "../error-reports";
import { features } from "../features";
import { usageAvailable } from "../usage";
import { appPlatform, availableExtensions } from "../extensions/registry";
import {
  availableAppModules,
  isModuleSettingsPaneOn,
  settingsPaneModule,
} from "../modules/registry";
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
  labs: "Labs",
};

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

/** Where an extension's settings are found, by its category. */
const CATEGORY_PANE: Readonly<Record<ExtensionCategory, SettingsPane>> = {
  agent: "agents",
  integration: "accounts",
  connection: "accounts",
  mail: "mail",
  drive: "drive",
  accounting: "accounting",
};

function normalizeSearchText(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function labSearchItems(): SettingsSearchItem[] {
  return LAB_FLAGS.filter((flag) => {
    const { platforms } = flag as FlagDefinition;
    return isLabVisible(flag) && (!platforms || platforms.includes(appPlatform()));
  }).map((flag) => ({
    id: labSearchAnchorId(flag.id),
    title: flag.title,
    pane: "labs",
    searchTerms: [flag.description, flag.stage, "labs experimental"],
  }));
}

function moduleSearchItems(): SettingsSearchItem[] {
  return availableAppModules().map(({ id, manifest }) => ({
    id: moduleSearchAnchorId(id),
    title: manifest.title,
    pane: "modules",
    searchTerms: [manifest.description, "module sidebar rail"],
  }));
}

function extensionSearchItems(): SettingsSearchItem[] {
  return availableExtensions()
    .filter(({ manifest }) => !SEARCH_ITEMS_BY_ID.has(manifest.id))
    .map(({ manifest }) => ({
      id: `extension-${manifest.id}`,
      title: manifest.name,
      pane: CATEGORY_PANE[manifest.category],
      // An agent's page is each agent's you add, not its kind's.
      ...(manifest.category === "agent" ? {} : { item: manifest.id }),
      searchTerms: [`${manifest.description} extension`],
    }));
}

export function searchSettings(
  query: string,
  items?: ReadonlyArray<SettingsSearchItem>,
): ReadonlyArray<SettingsSearchItem> {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) return [];
  const queryTokens = normalizedQuery.split(" ");

  const candidates: readonly SettingsSearchItem[] = items ?? [
    ...SETTINGS_SEARCH_ITEMS,
    ...moduleSearchItems(),
    ...labSearchItems(),
    ...extensionSearchItems(),
  ];
  return candidates
    .flatMap((item, index) => {
      if (item.available === false || (item.requires && !availableFeatures[item.requires]))
        return [];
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
