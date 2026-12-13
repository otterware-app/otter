import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from "electron";

import { getBrowserSession } from "../browser.ts";
import { deliver } from "./events.ts";
import { urlMatches, type Call } from "./manifest.ts";
import { tabOf } from "./tabs.ts";

type MenuItem = {
  id: string;
  title?: string;
  type?: string;
  checked?: boolean;
  contexts?: string[];
  parentId?: string;
  documentUrlPatterns?: string[];
  targetUrlPatterns?: string[];
  enabled?: boolean;
  visible?: boolean;
};
const menus = new Map<string, Map<string, MenuItem>>();
const menuOf = (extensionId: string) => {
  const items = menus.get(extensionId) ?? new Map<string, MenuItem>();
  menus.set(extensionId, items);
  return items;
};

export function extensionMenuItems(
  page: WebContents,
  params: ContextMenuParams,
): MenuItemConstructorOptions[] {
  const contexts = new Set(["all"]);
  if (params.isEditable) contexts.add("editable");
  if (params.selectionText.trim()) contexts.add("selection");
  if (params.linkURL) contexts.add("link");
  if (
    params.mediaType === "image" ||
    params.mediaType === "video" ||
    params.mediaType === "audio"
  ) {
    contexts.add(params.mediaType);
  }
  if (contexts.size === 1) contexts.add("page");
  if (params.frameURL) contexts.add("frame");
  const pageUrl = page.getURL();
  const target = params.linkURL || params.srcURL;
  const shown = (item: MenuItem) =>
    item.visible !== false &&
    (item.contexts ?? ["page"]).some((context) => contexts.has(context)) &&
    (!item.documentUrlPatterns || item.documentUrlPatterns.some((p) => urlMatches(p, pageUrl))) &&
    (!item.targetUrlPatterns ||
      (target !== "" && item.targetUrlPatterns.some((p) => urlMatches(p, target))));
  const groups: MenuItemConstructorOptions[] = [];
  for (const [extensionId, items] of menus) {
    const extension = getBrowserSession().extensions.getExtension(extensionId);
    if (!extension) continue;
    const build = (parentId?: string): MenuItemConstructorOptions[] =>
      [...items.values()]
        .filter((item) => item.parentId === parentId && shown(item))
        .map((item) => {
          if (item.type === "separator") return { type: "separator" as const };
          const children = build(item.id);
          const info = {
            menuItemId: item.id,
            ...(item.parentId ? { parentMenuItemId: item.parentId } : {}),
            editable: params.isEditable,
            pageUrl,
            ...(params.frameURL ? { frameUrl: params.frameURL } : {}),
            ...(params.linkURL ? { linkUrl: params.linkURL } : {}),
            ...(params.srcURL ? { srcUrl: params.srcURL } : {}),
            ...(params.selectionText ? { selectionText: params.selectionText } : {}),
            ...(params.mediaType !== "none" ? { mediaType: params.mediaType } : {}),
          };
          return {
            label: (item.title ?? extension.name).replace(/%s/g, params.selectionText.slice(0, 40)),
            enabled: item.enabled !== false,
            ...(item.type === "checkbox" || item.type === "radio"
              ? { type: item.type, checked: Boolean(item.checked) }
              : {}),
            ...(children.length > 0
              ? { submenu: children }
              : {
                  click: () => {
                    if (
                      menus.get(extensionId) !== items ||
                      items.get(item.id) !== item ||
                      page.isDestroyed()
                    )
                      return;
                    void deliver(extensionId, "contextMenus.onClicked", [
                      info,
                      tabOf(page.id, extensionId),
                    ]);
                  },
                }),
          };
        });
    const top = build();
    if (top.length === 0) continue;
    groups.push(top.length === 1 ? top[0]! : { label: extension.name, submenu: top });
  }
  return groups;
}

export function clearMenus(id: string) {
  menus.delete(id);
}

export const menuCalls: Record<string, Call> = {
  "contextMenus.create": (extension, [properties]) => {
    const item = properties as MenuItem;
    menuOf(extension.id).set(item.id, item);
  },
  "contextMenus.update": (extension, [id, properties]) => {
    const items = menuOf(extension.id);
    const item = items.get(String(id));
    if (item) items.set(item.id, { ...item, ...(properties as Partial<MenuItem>), id: item.id });
  },
  "contextMenus.remove": (extension, [id]) => {
    const items = menuOf(extension.id);
    const drop = (each: string) => {
      items.delete(each);
      for (const child of [...items.values()].filter((item) => item.parentId === each)) {
        drop(child.id);
      }
    };
    drop(String(id));
  },
  "contextMenus.removeAll": (extension) => menus.delete(extension.id),
};
