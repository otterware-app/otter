import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { RegisterHandler } from "@otter/contracts/operations";
import type { ClientCalls } from "@otter/contracts/operations";

export const handleShell: RegisterHandler<ClientCalls, IpcMainInvokeEvent> = (channel, handler) =>
  ipcMain.handle(channel, handler);
