import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { startChats, useChats } from "@otter/extension-agents/client/chat-store";
import { setHost } from "@otter/client/host";
import { startAccountFlags } from "@otter/client/otter-account";
import { startHeartbeat, startUsage } from "@otter/client/usage";
import {
  loadSyncedPreferences,
  onSyncedPreferenceArrival,
  syncedPreferenceChanged,
} from "@otter/client/preferences";
import type { ThemeSource, UpdateChannel } from "@otter/contracts";
import type { ReleaseTrack } from "@otter/contracts/flags";
import { toast } from "@otter/ui/components/toast";
import { startWebPresence } from "@otter/extension-agents/ui/web-presence";
import { closeRemovedChatPages } from "./home/chat-pages";
import { startBrowserUI } from "./browser-host";
import { usageSnapshot, usageTransport } from "./usage";

const marks = new Map<string, string>();
let resolveAgentContribution:
  | ((kind: string) => { Icon?: React.ComponentType } | undefined)
  | null = null;
let currentReleaseTrack: ReleaseTrack = import.meta.env.DEV ? "dev" : "stable";

function agentMark(kind: string): string | undefined {
  const Icon = resolveAgentContribution?.(kind)?.Icon;
  if (!Icon) return undefined;
  let svg = marks.get(kind);
  if (svg === undefined) {
    const host = document.createElement("div");
    const root = createRoot(host);
    flushSync(() => root.render(createElement(Icon)));
    svg = host.innerHTML.replace(/^<svg(?![^>]*xmlns=)/, '<svg xmlns="http://www.w3.org/2000/svg"');
    root.unmount();
    marks.set(kind, svg);
  }
  return svg || undefined;
}

/** @otter/client in this window, with its host: before the app renders. */
export async function startClient(): Promise<void> {
  startBrowserUI();
  window.addEventListener("storage", (event) => {
    // Another window's; this window's own (below) are dispatched, so untrusted.
    if (event.isTrusted && event.key) syncedPreferenceChanged(event.key);
  });
  // The window's readers of a synced preference hear another device's as they hear another window's.
  onSyncedPreferenceArrival((key, value) => {
    if (key === "otter:theme-source")
      void window.desktopBridge.nativeTheme.setThemeSource(value as ThemeSource);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
  });
  setHost({
    storage: {
      get: (key) => localStorage.getItem(key),
      set: (key, value) => localStorage.setItem(key, value),
    },
    focused: () => document.hasFocus(),
    onFocusChange: (listener) => {
      window.addEventListener("focus", listener);
      window.addEventListener("blur", listener);
      return () => {
        window.removeEventListener("focus", listener);
        window.removeEventListener("blur", listener);
      };
    },
    onLeave: (listener) => {
      window.addEventListener("pagehide", listener);
      return () => window.removeEventListener("pagehide", listener);
    },
    notice: ({ tone, title, body, timeout, action, onGone }) => {
      const id = toast[tone](title, {
        description: body,
        timeout,
        action: action && { label: action.label, onClick: action.run },
        onRemove: onGone,
      });
      return () => toast.close(id);
    },
    agentMark,
    usage: usageTransport,
    releaseTrack: () => currentReleaseTrack,
  });
  if (!import.meta.env.DEV && window.desktopBridge.updates) {
    const applyChannel = (channel: UpdateChannel) => {
      currentReleaseTrack = channel === "nightly" ? "nightly" : "stable";
    };
    window.desktopBridge.updates.onState((state) => applyChannel(state.channel));
    void window.desktopBridge.updates
      .getState()
      .then((state) => applyChannel(state.channel))
      .catch(() => {});
  }
  startAccountFlags();
  startUsage();
  startHeartbeat(usageSnapshot);
  // The browser's first render wears the account's palette.
  if (window.desktopBridge.platform === "web")
    await loadSyncedPreferences(true).catch((err) =>
      console.warn("Couldn't load UI preferences", err),
    );
  startChats();
  // Load extension registry icon lookup asynchronously so client-host stays off the initial chunk graph.
  setTimeout(() => {
    void import("./extensions/registry").then(({ agentContribution }) => {
      resolveAgentContribution = agentContribution;
    });
  }, 300);
  useChats.subscribe(closeRemovedChatPages);
  if (window.desktopBridge.platform === "web") startWebPresence();
}
