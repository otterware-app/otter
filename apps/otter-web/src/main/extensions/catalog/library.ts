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

function match(
  { id, name, description, contributes }: Searchable,
  words: string[],
  keys: readonly Capability[],
): Match | undefined {
  const title = normalized(name);
  const identity = normalized(id);
  const hasAll = (text: string) => words.every((word) => text.includes(word));
  if (keys.length && !keys.some((key) => contributes[key]?.length)) return;
  if (!words.length) return { rank: 0 };
  if (hasAll(title)) return { rank: title.startsWith(words.join(" ")) ? 0 : 1 };
  if (hasAll(identity)) return { rank: 2 };
  let best: Match | undefined;
  for (const [kind, label] of groups) {
    if (keys.length && !keys.includes(kind)) continue;
    for (const item of contributes[kind] ?? []) {
      const field = normalized(item.title);
      if (hasAll(field)) return { rank: 2, action: item.title };
      if (
        !best &&
        hasAll([title, identity, normalized(label), field, normalized(item.id)].join(" "))
      )
        best = { rank: 3, action: item.title };
    }
  }
  if (best) return best;
  if (hasAll([title, identity, normalized(description)].join(" "))) return { rank: 4 };
}

export type Listing = Match &
  ({ builtIn: UiExtension } | { entry: CatalogEntry; release: ExtensionRelease });

const PAGE_SIZE = 6;
export function library(builtIn: UiExtension[], entries: CatalogEntry[], browse: Browse) {
  const { query, filter } = browse;
  const words = normalized(query.trim()).split(/\s+/).filter(Boolean);
  const searching = !!words.length || !!filter.keys.length;
  const matches: Record<Collection, Listing[]> = {
    All: [],
    Discover: [],
    Installed: [],
    Updates: [],
    "Built in": [],
  };
  function listing(entry: CatalogEntry, release: ExtensionRelease | null) {
    if (!release) return;
    const manifest = release.otter;
    const result = match(
      { ...manifest, contributes: catalogContributions(manifest, true).declarations },
      words,
      filter.keys,
    );
    if (result) return { entry, release, ...result };
  }
  for (const entry of entries) {
    const current = listing(entry, entry.installed?.release ?? entry.latest);
    const update = canUpdate(entry) ? listing(entry, entry.latest) : undefined;
    if (current) matches[entry.installed ? "Installed" : "Discover"].push(current);
    if (update) matches.Updates.push(update);
    const result = current ?? update;
    if (result) matches.All.push(result);
  }
  for (const extension of builtIn) {
    const result = match(extension.manifest, words, filter.keys);
    if (result) {
      const row = { builtIn: extension, ...result };
      matches["Built in"].push(row);
      matches.All.push(row);
    }
  }

  const collections: Collection[] = [];
  if (searching) collections.push("All");
  if (entries.length) {
    collections.push("Discover", "Installed");
    if (entries.some(canUpdate)) collections.push("Updates");
  }
  if (builtIn.length) collections.push("Built in");
  const preferred = entries.some((entry) => !entry.installed)
    ? "Discover"
    : entries.length
      ? "Installed"
      : "Built in";
  const selected =
    browse.collection && collections.includes(browse.collection)
      ? browse.collection
      : searching
        ? "All"
        : preferred;
  const results = matches[selected].sort((a, b) => a.rank - b.rank);
  const total = results.length;
  const grouped = selected === "Built in" && !searching;
  const page = Math.max(0, Math.min(browse.page, Math.ceil(total / PAGE_SIZE) - 1));
  const start = grouped ? 0 : page * PAGE_SIZE;
  const shown = grouped ? results : results.slice(start, start + PAGE_SIZE);
  return {
    selected,
    total,
    page,
    start,
    shown,
    grouped,
    searching,
    collections: collections.map((name) => ({
      name,
      count: matches[name].length,
    })),
  };
}
