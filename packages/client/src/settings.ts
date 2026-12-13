import type { SettingsPatch, SyncSettings } from "@otter/contracts/settings";
import { ipc } from "./bridge.ts";
import { trackSetting } from "./usage.ts";

export const settingsApi = {
  get: (): Promise<SyncSettings> => ipc("settings:get"),
  set: (params: SettingsPatch): Promise<SyncSettings> => {
    for (const [key, value] of Object.entries(params)) trackSetting(key, value);
    return ipc("settings:set", params);
  },
};
