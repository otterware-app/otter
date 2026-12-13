import { app, shell } from "electron";

import { isPageUrl } from "../navigation-policy.ts";
import { getBrowserSession } from "../session.ts";
import { downloadItem, listDownloads } from "../downloads.ts";
import { deliver } from "./events.ts";
import { manifestOf, optionsUrlOf, urlMatches, type Call } from "./manifest.ts";
import { createTab } from "./tabs.ts";

const privacy = new Map<string, unknown>();

let downloadId = 0;

export function clearPrivacy(id: string) {
  for (const key of privacy.keys()) if (key.startsWith(id + " ")) privacy.delete(key);
}

export const serviceCalls: Record<string, Call> = {
  "downloads.download": (_extension, [options]) => {
    const { url } = (options ?? {}) as { url?: string };
    if (!url || !isPageUrl(url)) throw new Error("Can't download that address.");
    getBrowserSession().downloadURL(url);
    return ++downloadId;
  },
  "downloads.search": () =>
    listDownloads().map((d) => ({
      id: d.id,
      url: d.url,
      finalUrl: d.url,
      filename: d.path,
      state:
        d.state === "progressing"
          ? "in_progress"
          : d.state === "completed"
            ? "complete"
            : "interrupted",
      paused: d.paused,
      bytesReceived: d.received,
      totalBytes: d.total,
      fileSize: d.total,
      startTime: new Date(d.startTime).toISOString(),
      exists: d.state === "completed",
      incognito: false,
      danger: "safe",
      mime: "",
      canResume: d.paused,
    })),
  "downloads.pause": (_extension, [id]) => downloadItem(Number(id))?.pause(),
  "downloads.resume": (_extension, [id]) => downloadItem(Number(id))?.resume(),
  "downloads.cancel": (_extension, [id]) => downloadItem(Number(id))?.cancel(),
  "downloads.erase": () => [],
  "downloads.open": (_extension, [id]) => {
    const download = listDownloads().find((d) => d.id === Number(id));
    if (download) void shell.openPath(download.path);
  },
  "downloads.show": (_extension, [id]) => {
    const download = listDownloads().find((d) => d.id === Number(id));
    if (download) shell.showItemInFolder(download.path);
  },
  "downloads.showDefaultFolder": () => void shell.openPath(app.getPath("downloads")),

  "privacy.get": (extension, [name]) => {
    const key = `${extension.id} ${String(name)}`;
    return {
      value: privacy.has(key) ? privacy.get(key) : true,
      levelOfControl: "controllable_by_this_extension",
    };
  },
  "privacy.set": (extension, [name, details]) => {
    const value = (details as { value?: unknown } | undefined)?.value;
    privacy.set(`${extension.id} ${String(name)}`, value);
    void deliver(extension.id, `privacy.onChange:${String(name)}`, [
      { value, levelOfControl: "controlled_by_this_extension" },
    ]);
  },
  "privacy.clear": (extension, [name]) => privacy.delete(`${extension.id} ${String(name)}`),

  // What the manifest asked for is what it has; nothing optional is granted later.
  "permissions.contains": (extension, [request]) => {
    const manifest = manifestOf(extension);
    const { permissions = [], origins = [] } = (request ?? {}) as {
      permissions?: string[];
      origins?: string[];
    };
    const hosts = manifest.host_permissions ?? [];
    return (
      permissions.every((each) => (manifest.permissions ?? []).includes(each)) &&
      origins.every((origin) =>
        hosts.some((host) => host === origin || urlMatches(host, origin.replace(/\*/g, "x"))),
      )
    );
  },
  "permissions.getAll": (extension) => ({
    permissions: manifestOf(extension).permissions ?? [],
    origins: manifestOf(extension).host_permissions ?? [],
  }),
  "permissions.request": (extension, args, sender) =>
    serviceCalls["permissions.contains"]!(extension, args, sender),
  "permissions.remove": () => false,
  "permissions.addHostAccessRequest": () => undefined,
  "permissions.removeHostAccessRequest": () => undefined,

  "commands.getAll": (extension) =>
    Object.entries(manifestOf(extension).commands ?? {}).map(([name, command]) => ({
      name,
      description: command.description ?? "",
      shortcut: command.suggested_key?.mac ?? command.suggested_key?.default ?? "",
    })),
  "commands.update": () => undefined,
  "commands.reset": () => undefined,

  "management.setEnabled": () => {
    throw new Error("Extensions can't turn others on or off here.");
  },

  "runtime.openOptionsPage": (extension) => {
    const url = optionsUrlOf(extension.id, manifestOf(extension));
    if (url) void createTab(url);
  },
};
