import * as fs from "node:fs";
import * as path from "node:path";
import { type BrowserWindow, app, dialog, nativeImage } from "electron";
import { uninstallExtension } from "electron-chrome-web-store";

import { getBrowserSession } from "../browser.ts";
import { host } from "../host.ts";
import { manifestOf, optionsUrlOf, iconFile, type Manifest } from "./manifest.ts";

const extensionsDir = () => path.join(app.getPath("userData"), "Extensions");
/** Turned-off extensions wait here, where the Web Store's loader doesn't look. */
const disabledDir = () => path.join(app.getPath("userData"), "Disabled Extensions");

function installedVersion(root: string, id: string): string | null {
  const dir = path.join(root, id);
  try {
    for (const entry of fs.readdirSync(dir).toSorted().toReversed()) {
      const candidate = path.join(dir, entry);
      if (fs.existsSync(path.join(candidate, "manifest.json"))) return candidate;
    }
  } catch {
    // not there
  }
  return null;
}

export type BrowserExtension = {
  id: string;
  name: string;
  version: string;
  description: string;
  icon: string | null;
  optionsUrl: string | null;
  enabled: boolean;
  siteAccess: string;
  permissions: string[];
};

export function reachOf(
  manifest: Manifest & { content_scripts?: { matches?: string[] }[] },
): string {
  const hosts = [
    ...(manifest.host_permissions ?? []),
    ...(manifest.content_scripts ?? []).flatMap((script) => script.matches ?? []),
  ];
  if (hosts.some((host) => host === "<all_urls>" || /^\*:\/\/\*\/|^https?:\/\/\*\//.test(host))) {
    return "It can read and change what's on every site you visit in Otter.";
  }
  const names = [...new Set(hosts.map((host) => host.replace(/^[^:]+:\/\/|\/.*$/g, "")))];
  return names.length > 0
    ? `It can read and change what's on ${names.slice(0, 3).join(", ")}${names.length > 3 ? " and other sites" : ""}.`
    : "It doesn't ask to read the sites you visit.";
}

function describe(
  id: string,
  dir: string,
  manifest: Manifest & { name?: string; version?: string },
  enabled: boolean,
  name = manifest.name ?? id,
): BrowserExtension {
  const icon = nativeImage.createFromPath(
    path.join(dir, (iconFile(manifest.icons, 64) ?? "").replace(/^\//, "")),
  );
  return {
    id,
    name,
    version: manifest.version ?? "",
    description: manifest.description ?? "",
    icon: icon.isEmpty() ? null : icon.toDataURL(),
    optionsUrl: enabled ? optionsUrlOf(id, manifest) : null,
    enabled,
    siteAccess: reachOf(manifest),
    permissions: manifest.permissions ?? [],
  };
}

export function listExtensions(): BrowserExtension[] {
  const loaded = getBrowserSession()
    .extensions.getAllExtensions()
    .map((extension) =>
      describe(extension.id, extension.path, manifestOf(extension), true, extension.name),
    );
  const off: BrowserExtension[] = [];
  try {
    for (const id of fs.readdirSync(disabledDir())) {
      const dir = installedVersion(disabledDir(), id);
      if (!dir) continue;
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
      off.push(describe(id, dir, manifest, false));
    }
  } catch {
    // none turned off
  }
  return [...loaded, ...off].toSorted((a, b) => a.name.localeCompare(b.name));
}

export async function setExtensionEnabled(id: string, enabled: boolean): Promise<void> {
  const ses = getBrowserSession();
  if (!enabled) {
    if (!ses.extensions.getExtension(id)) return;
    ses.extensions.removeExtension(id);
    fs.mkdirSync(disabledDir(), { recursive: true });
    fs.renameSync(path.join(extensionsDir(), id), path.join(disabledDir(), id));
  } else {
    if (ses.extensions.getExtension(id)) return;
    fs.renameSync(path.join(disabledDir(), id), path.join(extensionsDir(), id));
    const dir = installedVersion(extensionsDir(), id);
    if (!dir) throw new Error("The extension's files are missing.");
    const extension = await ses.extensions.loadExtension(dir);
    if (manifestOf(extension).background?.service_worker) {
      await ses.serviceWorkers.startWorkerForScope(`chrome-extension://${id}/`).catch(() => {});
    }
  }
  host().logger.info("extensions", enabled ? "Turned on" : "Turned off", { id });
  host().broadcast("browser:extensionsChanged");
}

export async function removeExtension(id: string): Promise<void> {
  await uninstallExtension(id, { session: getBrowserSession() });
  fs.rmSync(path.join(disabledDir(), id), { recursive: true, force: true });
  host().broadcast("browser:extensionsChanged");
}

export async function loadUnpacked(owner: BrowserWindow | null): Promise<BrowserExtension | null> {
  const options = {
    title: "Load an unpacked extension",
    buttonLabel: "Select",
    properties: ["openDirectory"] as "openDirectory"[],
  };
  const { canceled, filePaths } = owner
    ? await dialog.showOpenDialog(owner, options)
    : await dialog.showOpenDialog(options);
  const dir = filePaths[0];
  if (canceled || !dir) return null;
  if (!fs.existsSync(path.join(dir, "manifest.json"))) {
    throw new Error("That folder has no manifest.json.");
  }
  const ses = getBrowserSession();
  const extension = await ses.extensions.loadExtension(dir, { allowFileAccess: true });
  const target = path.join(extensionsDir(), extension.id, extension.version || "0");
  if (path.resolve(dir) !== path.resolve(target)) {
    ses.extensions.removeExtension(extension.id);
    fs.rmSync(path.join(extensionsDir(), extension.id), { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(dir, target, { recursive: true });
    await ses.extensions.loadExtension(target, { allowFileAccess: true });
  }
  host().broadcast("browser:extensionsChanged");
  return listExtensions().find((each) => each.id === extension.id) ?? null;
}
