import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { RegisterHandler } from "@otter/contracts/operations";
import type { BrowserCalls } from "../protocol.ts";

export const handleBrowser: RegisterHandler<BrowserCalls, IpcMainInvokeEvent> = (
  channel,
  handler,
) => ipcMain.handle(channel, handler);
