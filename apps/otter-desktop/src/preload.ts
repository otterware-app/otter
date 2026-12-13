import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
// Keep Sentry's IPC confined to this preload's window.
import "@sentry/electron/preload";

import {
  UPDATE_STATE_CHANNEL,
  type DesktopBridge,
  type NativeThemeInfo,
  type ThemeSource,
  type UpdateState,
} from "@otter/contracts";

import { featuresFor } from "./os/features.ts";

function subscribe(channel: string, listener: (params: unknown) => void): () => void {
  const handler = (_event: IpcRendererEvent, params: unknown) => listener(params);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

// Channels served directly by Electron's main process never need to wait for the backend utility process.
const MAIN_CHANNEL_PREFIXES = ["window:", "browser:", "app:", "edit:"];
const MAIN_CHANNELS = new Set(["gmail:dragAttachment"]);
const isMainChannel = (channel: string) =>
  MAIN_CHANNELS.has(channel) || MAIN_CHANNEL_PREFIXES.some((prefix) => channel.startsWith(prefix));

// The window opens while the backend starts; its channels exist once it's ready.
const backendReady = ipcRenderer.invoke("backend:ready");

const bridge: DesktopBridge = {
  platform: process.platform,
  features: featuresFor(process.platform),
  invoke: <T>(channel: string, params?: unknown) =>
    (isMainChannel(channel)
      ? ipcRenderer.invoke(channel, params)
      : backendReady.then(() => ipcRenderer.invoke(channel, params))) as Promise<T>,
  on: subscribe,
  openExternal: async (url: string) => {
    const opened = (await ipcRenderer.invoke("shell:openExternal", url)) as boolean;
    if (!opened) throw new Error("Failed to open URL");
  },
  region: () => ipcRenderer.invoke("app:region") as Promise<string | undefined>,
  nativeTheme: {
    getInfo: () => ipcRenderer.invoke("nativeTheme:getInfo") as Promise<NativeThemeInfo>,
    setThemeSource: (source: ThemeSource) =>
      ipcRenderer.invoke("nativeTheme:setThemeSource", source) as Promise<void>,
  },
  updates: {
    getState: () => ipcRenderer.invoke("updates:getState") as Promise<UpdateState>,
    check: () => ipcRenderer.invoke("updates:check") as Promise<UpdateState>,
    setChannel: (channel) =>
      ipcRenderer.invoke("updates:setChannel", channel) as Promise<UpdateState>,
    download: () => ipcRenderer.invoke("updates:download") as Promise<UpdateState>,
    install: () => ipcRenderer.invoke("updates:install") as Promise<void>,
    onState: (listener) =>
      subscribe(UPDATE_STATE_CHANNEL, (state) => listener(state as UpdateState)),
  },
};

contextBridge.exposeInMainWorld("desktopBridge", bridge);
