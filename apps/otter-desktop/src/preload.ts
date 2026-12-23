import type { Output, Respond } from "@otter/contracts/rpc/transport";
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

const replies = new Map<string | number, Respond>();
ipcRenderer.on("otter:rpc", (_, response: Output) => {
  const reply = replies.get(response.requestId);
  if (response._tag === "Exit") replies.delete(response.requestId);
  reply?.(response);
});

const bridge: DesktopBridge = {
  platform: process.platform,
  features: featuresFor(process.platform),
  rpc(message, respond) {
    if (message._tag === "Request") replies.set(message.id, respond);
    ipcRenderer.send("otter:rpc", message);
  },
  shell: (channel, params) => ipcRenderer.invoke(channel, params),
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
