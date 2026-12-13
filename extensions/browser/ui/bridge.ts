import { clientFor, listenerFor } from "@otter/client/bridge";
import type { BrowserCalls, BrowserEvents } from "../protocol.ts";
export const browserCall = clientFor<BrowserCalls>();
export const onBrowser = listenerFor<BrowserEvents>();
