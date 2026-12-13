import * as path from "node:path";
import { Notification, nativeImage, type Extension } from "electron";

import { host } from "../host.ts";
import { deliver } from "./events.ts";
import type { Call } from "./manifest.ts";

const notifications = new Map<string, Map<string, Notification>>();

export function clearNotifications(extensionId: string) {
  const active = notifications.get(extensionId);
  notifications.delete(extensionId);
  if (!active) return;
  for (const notification of active.values()) {
    try {
      notification.close();
    } catch (error) {
      host().logger.warn("extensions", "Couldn't close an extension notification", {
        extensionId,
        error: String(error),
      });
    }
  }
}

function showNotification(extension: Extension, id: string, options: Record<string, unknown>) {
  const active = notifications.get(extension.id) ?? new Map<string, Notification>();
  notifications.set(extension.id, active);
  const previous = active.get(id);
  const iconUrl = typeof options.iconUrl === "string" ? options.iconUrl : "";
  const icon = iconUrl.startsWith("data:")
    ? nativeImage.createFromDataURL(iconUrl)
    : iconUrl
      ? nativeImage.createFromPath(path.join(extension.path, iconUrl.replace(/^\//, "")))
      : undefined;
  const notification = new Notification({
    title: String(options.title ?? extension.name),
    body: String(options.message ?? ""),
    silent: Boolean(options.silent),
    ...(icon && !icon.isEmpty() ? { icon } : {}),
  });
  const current = () =>
    notifications.get(extension.id) === active && active.get(id) === notification;
  notification.on("click", () => {
    if (current()) void deliver(extension.id, "notifications.onClicked", [id]);
  });
  notification.on("close", () => {
    if (!current()) return;
    active.delete(id);
    if (!active.size) notifications.delete(extension.id);
    void deliver(extension.id, "notifications.onClosed", [id, true]);
  });
  active.set(id, notification);
  previous?.close();
  notification.show();
}

export const notificationCalls: Record<string, Call> = {
  "notifications.create": (extension, [id, options]) =>
    showNotification(extension, String(id), (options ?? {}) as Record<string, unknown>),
  "notifications.update": (extension, [id, options]) => {
    if (!notifications.get(extension.id)?.has(String(id))) return false;
    showNotification(extension, String(id), (options ?? {}) as Record<string, unknown>);
    return true;
  },
  "notifications.clear": (extension, [id]) => {
    const notification = notifications.get(extension.id)?.get(String(id));
    notification?.close();
    return Boolean(notification);
  },
  "notifications.getAll": (extension) =>
    Object.fromEntries(
      [...(notifications.get(extension.id)?.keys() ?? [])].map((id) => [id, true]),
    ),
  "notifications.getPermissionLevel": () => "granted",
};
