import { clientFor, listenerFor } from "@otter/client/bridge";
import type { BrowserCalls, BrowserEvents } from "../protocol.ts";
import type { DesktopBridge } from "@otter/contracts";

/** The app's preload: `window.desktopBridge`. */
export const desktopBridge = () =>
  (globalThis as unknown as { desktopBridge: DesktopBridge }).desktopBridge;

export const browserCall = clientFor<BrowserCalls>();
export const onBrowser = listenerFor<BrowserEvents>();
