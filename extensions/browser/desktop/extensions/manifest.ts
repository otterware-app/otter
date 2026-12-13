import type { Extension, WebContents } from "electron";

export type Manifest = {
  description?: string;
  homepage_url?: string;
  icons?: { [size: number]: string };
  action?: {
    default_title?: string;
    default_icon?: string | { [size: number]: string };
    default_popup?: string;
  };
  options_page?: string;
  options_ui?: { page?: string };
  permissions?: string[];
  host_permissions?: string[];
  commands?: Record<string, { description?: string; suggested_key?: Record<string, string> }>;
  background?: { service_worker?: string };
  key?: string;
};

export const manifestOf = (extension: Extension) => extension.manifest as Manifest;

export type Call = (extension: Extension, args: unknown[], sender: WebContents | null) => unknown;

export function absolute(extensionId: string, url: string): string {
  return new URL(url, `chrome-extension://${extensionId}/`).href;
}

export function iconFile(icons: string | { [size: number]: string } | undefined, size: number) {
  if (!icons || typeof icons === "string") return icons;
  const sizes = Object.keys(icons)
    .map(Number)
    .toSorted((a, b) => a - b);
  const best = sizes.find((each) => each >= size) ?? sizes[sizes.length - 1];
  return best === undefined ? undefined : icons[best];
}

export function urlMatches(pattern: string, url: string): boolean {
  if (pattern === "<all_urls>") return /^(https?|file|ftp):/.test(url);
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/^\\\*:/, "(https?):")
    .replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(url);
}

export function optionsUrlOf(id: string, manifest: Manifest): string | null {
  const page = manifest.options_ui?.page ?? manifest.options_page;
  return page ? absolute(id, page) : null;
}
