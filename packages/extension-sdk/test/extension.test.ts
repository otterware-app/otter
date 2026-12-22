import * as S from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  EXTENSION_API_VERSION,
  MAX_CATALOG_CHARS,
  MAX_RELEASE_CHARS,
  buildCatalog,
  compareVersions,
  defineExtension,
  packExtension,
  readCatalog,
  readExtension,
  resolveContributions,
  sha256,
  verifyCatalog,
  verifyRelease,
} from "../src/index.ts";
import {
  activeExtensions,
  canUpdate,
  storedInstallation,
  type CatalogSnapshot,
} from "../src/host.ts";

const readInstallation = S.decodeUnknownSync(storedInstallation, {
  onExcessProperty: "error",
});
const manifest = defineExtension({
  apiVersion: EXTENSION_API_VERSION,
  id: "acme.issues",
  name: "Issues",
  description: "Track issues locally.",
  dataUse: "Stored on this device.",
  platforms: ["mac", "linux", "web"],
  permissions: ["storage.local", "agent.write", "agent.read", "mail.readSelectedSubject"],
  contributes: {
    connectionProviders: [{ id: "project", title: "Project" }],
    modules: [{ id: "issues", title: "Issues" }],
    commands: [{ id: "find", title: "Find issues", action: "list" }],
    tools: [
      { id: "find", title: "Find issues", action: "list" },
      { id: "add", title: "Create issue", action: "create" },
    ],
    messageActions: [{ id: "add", title: "Create issue", action: "create" }],
  },
});

const pack = (version = "1.0.0") => packExtension({ version, otter: manifest });

describe("declarative releases", () => {
  it("points authors to invalid manifest fields", () => {
    expect(() => defineExtension({ ...manifest, name: " Leading space" })).toThrow(
      /visible text[\s\S]*name/,
    );
    expect(() => defineExtension({ ...manifest, permissions: ["storage.local"] })).toThrow(
      /exactly the permissions[\s\S]*permissions/,
    );
  });
  it("allows explicit undefined on optional contribution lists", async () => {
    const otter = defineExtension({
      ...manifest,
      contributes: { ...manifest.contributes, settings: undefined },
    });
    expect(await packExtension({ otter, version: "1.0.0" })).toEqual(await pack());
  });

  it.each([EXTENSION_API_VERSION - 1, EXTENSION_API_VERSION + 1])(
    "rejects API %i even when the release digest and catalog pin are valid",
    async (apiVersion) => {
      const current = await pack();
      const payload = { version: "2.0.0", otter: { ...manifest, apiVersion } };
      const release = { ...payload, sha256: await sha256(JSON.stringify(payload)) };
      const expected = `Expected Otter extension API ${EXTENSION_API_VERSION}, received ${apiVersion}. Rebuild`;
      expect(() => defineExtension(payload.otter as typeof manifest)).toThrow(expected);
      await expect(readExtension(JSON.stringify(release))).rejects.toThrow(expected);
      expect(
        resolveContributions(payload.otter as typeof manifest, manifest.permissions),
      ).toBeNull();

      const directory = await buildCatalog([current]);
      expect(directory.apiVersion).toBe(EXTENSION_API_VERSION);
      for (const feed of [
        { ...directory, apiVersion },
        { ...directory, releases: [current, release] },
      ]) {
        const json = JSON.stringify(feed);
        await expect(readCatalog(json, await sha256(json))).rejects.toThrow(expected);
      }

      const installed = {
        release: current,
        previous: null,
        enabled: true,
        grants: [],
        connections: [],
        source: "directory",
        activation: crypto.randomUUID(),
      };
      expect(() => readInstallation({ ...installed, release })).toThrow(expected);
      expect(() => readInstallation({ ...installed, previous: release })).toThrow(expected);
      expect(
        canUpdate({
          id: manifest.id,
          source: "directory",
          installed,
          latest: release as typeof current,
        }),
      ).toBe(false);
    },
  );

  it("accepts a trusted rollback candidate on the same API with its own immutable digest", async () => {
    const release = await pack("2.0.0");
    const previous = await pack("1.0.0");
    const state = readInstallation({
      release,
      previous,
      enabled: true,
      grants: [],
      connections: [],
      source: "private",
      activation: crypto.randomUUID(),
    });
    expect(await verifyRelease(state.previous)).toEqual(previous);
    expect(previous.sha256).not.toBe(release.sha256);
    await expect(verifyRelease({ ...previous, sha256: release.sha256 })).rejects.toThrow("digest");
  });

  it.each([
    { apiVersion: undefined },
    { apiVersion: String(EXTENSION_API_VERSION) },
    { id: "issues" },
    { id: "otter.tools" },
    { id: "otterware.tools" },
    { id: "acme.Some.Else" },
    { id: "acme.abc\u0000" },
    { name: "Acme\u202e" },
    { name: " " },
    { name: "\u200b" },
    { description: "a".repeat(281) },
    { permissions: ["storage.local"] },
    { permissions: [...manifest.permissions, "mail.readAll"] },
    { permissions: [...manifest.permissions, "storage.local"] },
    { platforms: ["ios"] },
    { platforms: ["web", "web"] },
    { main: "index.js" },
    { contributes: { ...manifest.contributes, scripts: [] } },
    {
      contributes: {
        ...manifest.contributes,
        commands: [{ id: "go", title: "Go", action: "run" }],
      },
    },
    {
      contributes: {
        ...manifest.contributes,
        commands: [{ ...manifest.contributes.commands![0], source: "input" }],
      },
    },
    {
      contributes: {
        ...manifest.contributes,
        tools: [...manifest.contributes.tools!, ...manifest.contributes.tools!],
      },
    },
  ])("rejects undeclared or unsupported fields and inconsistent grants %#", (patch) => {
    expect(() => defineExtension({ ...manifest, ...patch } as typeof manifest)).toThrow();
  });

  it("only requests permissions for declared contributions", () => {
    const { messageActions: _, ...contributes } = manifest.contributes;
    expect(() => defineExtension({ ...manifest, contributes })).toThrow("exactly the permissions");
  });

  it("hashes the canonical package and rejects any change", async () => {
    const release = await pack();
    const reordered = JSON.stringify(
      { sha256: release.sha256, otter: release.otter, version: release.version },
      null,
      2,
    );
    expect(await readExtension(reordered)).toEqual(release);
    await expect(verifyRelease({ ...release, version: "2.0.0" })).rejects.toThrow("digest");
    await expect(
      verifyRelease({ ...release, otter: { ...release.otter, name: "Else" } }),
    ).rejects.toThrow("digest");
    await expect(verifyRelease({ ...release, scripts: {} })).rejects.toThrow();
  });

  it("limits inputs before parsing and supports only canonical numeric versions", async () => {
    await expect(readExtension(" ".repeat(MAX_RELEASE_CHARS + 1))).rejects.toThrow("large");
    await expect(readCatalog(" ".repeat(MAX_CATALOG_CHARS + 1), "")).rejects.toThrow("large");
    for (const version of ["latest", "1.0", "1.02.3", "1.0.0+build", "1.0.0-beta"])
      await expect(pack(version)).rejects.toThrow();
  });

  it("requires a matching digest for the exact catalog bytes and every release", async () => {
    const catalog = await buildCatalog([await pack()]);
    const json = JSON.stringify(catalog);
    const pin = await sha256(json);
    expect(await readCatalog(json, pin)).toEqual(catalog);
    await expect(readCatalog(json + "\n", pin)).rejects.toThrow("digest");
    catalog.releases[0].version = "2.0.0";
    const tampered = JSON.stringify(catalog);
    await expect(readCatalog(tampered, await sha256(tampered))).rejects.toThrow("digest");
  });

  it("rejects extra catalog metadata and duplicate withdrawals", async () => {
    const directory = await buildCatalog([await pack()]);
    await expect(verifyCatalog({ ...directory, script: "run" })).rejects.toThrow();
    const withdrawal = { id: manifest.id, version: "1.0.0" };
    await expect(buildCatalog([], [withdrawal, withdrawal])).rejects.toThrow("only once");
  });

  it("orders versions numerically and rejects ambiguous versions", async () => {
    const [early, late] = await Promise.all([pack("1.2.0"), pack("1.10.0")]);
    expect(compareVersions(early.version, late.version)).toBeLessThan(0);
    expect((await buildCatalog([early, late])).releases).toEqual([late, early]);
    await expect(buildCatalog([early, late, early])).rejects.toThrow("only once");
  });
});

it("resolves each surface against current grants without mutating the installed manifest", async () => {
  const release = await pack();
  const snapshot: CatalogSnapshot = {
    owner: "fixture",
    revision: 1,
    developerMode: false,
    entries: [
      {
        id: manifest.id,
        source: "directory",
        latest: await pack("1.1.0"),
        activation: crypto.randomUUID(),
        installed: {
          release,
          grants: ["storage.local", "agent.read"],
          enabled: true,
          connections: [],
          previous: null,
        },
      },
    ],
  };
  const entry = snapshot.entries[0];
  const installed = entry.installed!;
  expect(canUpdate(entry)).toBe(true);
  const [active] = activeExtensions(snapshot);
  expect(active.activation).toBe(entry.activation);
  expect(activeExtensions({ ...snapshot, entries: [{ ...entry, activation: undefined }] })).toEqual(
    [],
  );
  expect(active.manifest.contributes.messageActions).toBeUndefined();
  expect(active.manifest.contributes.tools?.map(({ id }) => id)).toEqual(["find"]);
  expect(active.manifest.contributes.modules).toEqual(manifest.contributes.modules);
  expect(release.otter).toEqual(manifest);
  installed.grants = [];
  expect(activeExtensions(snapshot)).toEqual([]);
  installed.grants = [...manifest.permissions];
  installed.enabled = false;
  expect(activeExtensions(snapshot)).toEqual([]);
  installed.enabled = true;
  entry.blocked = "Withdrawn";
  expect(activeExtensions(snapshot)).toEqual([]);
});
