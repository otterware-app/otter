import { ipc } from "@otter/client/bridge";
import { features } from "../features";

/** Tells main about the menu bar (the Mac app's tray); elsewhere, as on the web, there is none. */
export function tellMain(channel: string, params?: unknown): void {
  if (!features.menuBar) return;
  ipc(channel, params).catch((err: unknown) => console.warn(`[menuBar] ${channel} failed`, err));
}
