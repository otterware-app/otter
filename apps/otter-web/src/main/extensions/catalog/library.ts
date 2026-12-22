import { canUpdate, type CatalogEntry } from "@otterware/sdk/host";
import type { Contribution, ExtensionRelease } from "@otterware/sdk";
import type { ExtensionContributes } from "@otter/contracts/extensions";
import { normalizeSearchText } from "../../search-text";
import type { UiExtension } from "../types";
import { catalogContributions } from "./contributions";

export type Capability = keyof ExtensionContributes;
export type Declarations = Partial<Record<Capability, readonly Contribution[]>>;
export const groups = [
  ["modules", "Modules"],
  ["connectionProviders", "Connections"],
  ["agentTypes", "Agent types"],
  ["commands", "Commands"],
  ["search", "Search"],
  ["messageActions", "Mail actions"],
  ["messageCards", "Mail features"],
  ["messageBodies", "Mail features"],
  ["tools", "Agent tools"],
  ["settings", "Settings"],
] as const satisfies readonly [Capability, string][];

export const filters = [
  { label: "All types", keys: [] },
  { label: "Modules", keys: ["modules"] },
  { label: "Connections", keys: ["connectionProviders"] },
  { label: "Mail actions and features", keys: ["messageActions", "messageCards", "messageBodies"] },
  { label: "Agent tools", keys: ["tools"] },
  { label: "Agent types", keys: ["agentTypes"] },
  { label: "Commands", keys: ["commands"] },
  { label: "Search", keys: ["search"] },
] as const satisfies readonly { label: string; keys: Capability[] }[];

export type Category = (typeof filters)[number];
export type Collection = "Discover" | "Installed" | "Updates" | "Built in" | "All";
export type Browse = { query: string; filter: Category; collection?: Collection; page: number };
export const initialBrowse: Browse = { query: "", filter: filters[0], page: 0 };
type Match = { rank: number; action?: string };
type Searchable = { id: string; name: string; description: string; contributes: Declarations };

function normalized(text: string) {
  return normalizeSearchText(text.replace(/[-_.:]+/g, " "));
}

const includesAll = (text: string, words: string[]) => words.every((word) => text.includes(word));

function matchContribution(
  contributes: Declarations,
  packageText: string,
  words: string[],
  keys: readonly Capability[],
): Match | undefined {
  const items = groups
    .filter(([kind]) => !keys.length || keys.includes(kind))
    .flatMap(([kind, label]) =>
      (contributes[kind] ?? []).map(({ id, title }) => ({ id, title, label })),
    );
  const byTitle = items.find(({ title }) => includesAll(normalized(title), words));
  if (byTitle) return { rank: 2, action: byTitle.title };
  const withItsPackage = items.find(({ id, title, label }) =>
    includesAll(
      [packageText, normalized(label), normalized(title), normalized(id)].join(" "),
      words,
    ),
  );
  if (withItsPackage) return { rank: 3, action: withItsPackage.title };
}

function match(
  { id, name, description, contributes }: Searchable,
  words: string[],
  keys: readonly Capability[],
): Match | undefined {
  if (keys.length && !keys.some((key) => contributes[key]?.length)) return;
  if (!words.length) return { rank: 0 };
  const title = normalized(name);
  const identity = normalized(id);
  if (includesAll(title, words)) return { rank: title.startsWith(words.join(" ")) ? 0 : 1 };
  if (includesAll(identity, words)) return { rank: 2 };
  const packageText = `${title} ${identity}`;
  const contribution = matchContribution(contributes, packageText, words, keys);
  if (contribution) return contribution;
  if (includesAll(`${packageText} ${normalized(description)}`, words)) return { rank: 4 };
}

export type Listing = Match &
  ({ builtIn: UiExtension } | { entry: CatalogEntry; release: ExtensionRelease });
type Search = { words: string[]; keys: readonly Capability[] };

function listRelease(
  entry: CatalogEntry,
  release: ExtensionRelease | null,
  { words, keys }: Search,
): Listing | undefined {
  if (!release) return;
  const { declarations } = catalogContributions(release.otter, true);
  const found = match({ ...release.otter, contributes: declarations }, words, keys);
  return found && { entry, release, ...found };
}

function listByCollection(builtIn: UiExtension[], entries: CatalogEntry[], search: Search) {
  const lists: Record<Collection, Listing[]> = {
    All: [],
    Discover: [],
    Installed: [],
    Updates: [],
    "Built in": builtIn.flatMap((extension) => {
      const found = match(extension.manifest, search.words, search.keys);
      return found ? [{ builtIn: extension, ...found }] : [];
    }),
  };
  for (const entry of entries) {
    const current = listRelease(entry, entry.installed?.release ?? entry.latest, search);
    const update = canUpdate(entry) ? listRelease(entry, entry.latest, search) : undefined;
    if (current) lists[entry.installed ? "Installed" : "Discover"].push(current);
    if (update) lists.Updates.push(update);
    const either = current ?? update;
    if (either) lists.All.push(either);
  }
  lists.All.push(...lists["Built in"]);
  return lists;
}

function availableCollections(
  builtIn: UiExtension[],
  entries: CatalogEntry[],
  searching: boolean,
): Collection[] {
  const available: [Collection, boolean][] = [
    ["All", searching],
    ["Discover", entries.length > 0],
    ["Installed", entries.length > 0],
    ["Updates", entries.some(canUpdate)],
    ["Built in", builtIn.length > 0],
  ];
  return available.filter(([, present]) => present).map(([name]) => name);
}

function defaultCollection(entries: CatalogEntry[], searching: boolean): Collection {
  if (searching) return "All";
  if (entries.some((entry) => !entry.installed)) return "Discover";
  return entries.length ? "Installed" : "Built in";
}

const PAGE_SIZE = 6;
export function library(builtIn: UiExtension[], entries: CatalogEntry[], browse: Browse) {
  const { query, filter, collection } = browse;
  const words = normalized(query.trim()).split(/\s+/).filter(Boolean);
  const searching = !!words.length || !!filter.keys.length;
  const lists = listByCollection(builtIn, entries, { words, keys: filter.keys });
  const collections = availableCollections(builtIn, entries, searching);
  const selected =
    collection && collections.includes(collection)
      ? collection
      : defaultCollection(entries, searching);
  const results = lists[selected].sort((a, b) => a.rank - b.rank);
  const total = results.length;
  const grouped = selected === "Built in" && !searching;
  const page = Math.max(0, Math.min(browse.page, Math.ceil(total / PAGE_SIZE) - 1));
  const start = grouped ? 0 : page * PAGE_SIZE;
  return {
    selected,
    total,
    page,
    start,
    shown: grouped ? results : results.slice(start, start + PAGE_SIZE),
    grouped,
    searching,
    collections: collections.map((name) => ({ name, count: lists[name].length })),
  };
}
