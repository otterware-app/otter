import type { UiExtension } from "@otter/otter-web/extension-kit";
import { HardDriveUploadIcon } from "lucide-react";

import { manifest } from "../manifest";
import { OtterDriveDialogs, saveToOtterDrive } from "./dialogs";
import { DriveGlyph } from "./glyph";
import { OtterDriveIcon } from "./icon";
import { bodyLinks, paletteSearch } from "./search";
import { OtterDriveSettingsPane } from "./settings";
import { DriveMain, DriveSidebar } from "./workspace";

export default {
  manifest,
  Icon: OtterDriveIcon,
  accountService: { item: "otter", target: "otter-services" },
  modules: [
    {
      id: "drive",
      Icon: DriveGlyph,
      Sidebar: DriveSidebar,
      Settings: OtterDriveSettingsPane,
      Main: DriveMain,
    },
  ],
  messageActions: [
    {
      id: "otter-drive:save",
      label: "Save to Otter Drive",
      menuLabel: "Save to Otter Drive…",
      Icon: HardDriveUploadIcon,
      run: saveToOtterDrive,
    },
  ],
  Dialogs: OtterDriveDialogs,
  paletteSearch,
  bodyLinks,
} satisfies UiExtension;
