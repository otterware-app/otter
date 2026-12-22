import { expect, it } from "vite-plus/test";
import { defineExtension, EXTENSION_API_VERSION } from "@otterware/sdk";
import type { CatalogEntry } from "@otterware/sdk/host";
import type { UiExtension } from "../types";
import { filters, initialBrowse, library } from "./library";

const builtIn: UiExtension = {
  manifest: {
    apiVersion: EXTENSION_API_VERSION,
    id: "agenda",
    name: "Agenda",
    description: "See your schedule.",
    dataUse: "Local",
    contributes: { tools: [{ id: "read-event", title: "Read a calendar event" }] },
  },
};

function entry(id: string, name: string, installed = false): CatalogEntry {
  const otter = defineExtension({
    apiVersion: EXTENSION_API_VERSION,
    id,
    name,
    description: "Organize an agenda for a meeting.",
    dataUse: "Local",
    platforms: ["mac", "web"],
    permissions: ["storage.local", "mail.readSelectedSubject"],
    contributes: {
      modules: [{ id: "lists", title: "Notebooks" }],
      connectionProviders: [{ id: "project", title: "Project" }],
      commands: [{ id: "find", title: "Find a note", action: "list" }],
      messageActions: [{ id: "save", title: "Make note from email", action: "create" }],
    },
  });
  return {
    id,
    latest: { otter, version: "2.0.0", sha256: "b".repeat(64) },
    installed: installed
      ? {
          release: { otter, version: "1.0.0", sha256: "a".repeat(64) },
          previous: null,
          enabled: false,
          grants: [],
          connections: [],
        }
      : null,
    source: "directory",
  };
}

const published = entry("lighthouse.notes", "Café notes");
const paused = entry("studio.notes", "Studio notes", true);

it("ranks owning packages once, ahead of references from other descriptions", () => {
  const results = library([builtIn], [published, paused], { ...initialBrowse, query: "agenda" });
  expect(results.shown.map((result) => result.rank)).toEqual([0, 4, 4]);
  expect(results.shown[0]).toMatchObject({ builtIn });
  expect(results.collections).toEqual([
    { name: "All", count: 3 },
    { name: "Discover", count: 1 },
    { name: "Installed", count: 1 },
    { name: "Updates", count: 1 },
    { name: "Built in", count: 1 },
  ]);
});

it("combines accent-insensitive names, publisher IDs and actions inside the chosen type", () => {
  const matches = (query: string, label: string) =>
    library([builtIn], [published, paused], {
      ...initialBrowse,
      query,
      filter: filters.find((filter) => filter.label === label)!,
    }).shown;
  expect(matches("cafe lighthouse:notes eMail", "Mail actions and features")).toMatchObject([
    { entry: published, action: "Make note from email" },
  ]);
  expect(matches("email", "Commands")).toEqual([]);
  expect(matches("lighthouse", "Search")).toMatchObject([{ entry: published }]);
  expect(matches("agenda read", "Agent tools")).toMatchObject([
    { builtIn, action: "Read a calendar event" },
  ]);
});

it("finds a renamed release and newly offered tools without labeling them installed", () => {
  const project = entry("studio.notes", "Notebook", true);
  const manifest = project.latest!.otter;
  Object.assign(project.latest!, {
    otter: defineExtension({
      ...manifest,
      name: "Meeting journal",
      permissions: [...manifest.permissions, "agent.read"],
      contributes: {
        ...manifest.contributes,
        tools: [{ id: "find", title: "Read a meeting", action: "list" }],
      },
    }),
  });
  const browse = {
    ...initialBrowse,
    query: "read a meeting",
    filter: filters.find((filter) => filter.label === "Agent tools")!,
  };
  const results = library([], [project], browse);
  expect(results.shown).toMatchObject([{ release: project.latest, action: "Read a meeting" }]);
  expect(results.collections).toContainEqual({ name: "Installed", count: 0 });
  expect(results.collections).toContainEqual({ name: "Updates", count: 1 });
  expect(
    library([], [project], { ...initialBrowse, collection: "Updates", query: "journal" }).shown,
  ).toMatchObject([{ release: project.latest }]);
});

it("keeps unavailable versions manageable and returns to a valid view after an update", () => {
  const blocked = { ...paused, blocked: "Publisher withdrew this version." };
  const browse = { ...initialBrowse, collection: "Updates" as const };
  expect(library([], [blocked], browse).shown).toMatchObject([{ entry: blocked }]);
  const current = { ...paused, latest: paused.installed!.release };
  const after = library([], [current], browse);
  expect(after.selected).toBe("Installed");
  expect(after.collections.map(({ name }) => name)).not.toContain("Updates");
  expect(library([], [{ ...paused, latest: null }], browse).selected).toBe("Installed");
});

it("clamps the page when the last available entry is installed", () => {
  const entries = Array.from({ length: 7 }, (_, i) => entry("studio.item-" + i, "List " + i));
  const browse = { ...initialBrowse, collection: "Discover" as const, page: 1 };
  expect(library([], entries, browse)).toMatchObject({ start: 6, total: 7 });
  const result = library([], entries.slice(0, -1), browse);
  expect(result).toMatchObject({ page: 0, start: 0, total: 6 });
  expect(result.shown).toHaveLength(6);
});
