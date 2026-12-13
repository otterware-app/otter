import type { UiExtension } from "@otter/otter-web/extension-kit";

import { manifest } from "../manifest";
import { ReceiptTextIcon } from "lucide-react";

import { OtterAccountingDialogs } from "./dialogs/host";
import { openDialog } from "./dialog-state";
import { AccountingGlyph, OtterAccountingIcon } from "./glyph";
import { commands, paletteSearch } from "./search";
import { OtterAccountingSettingsPane } from "./settings";
import { AccountingSidebar } from "./sidebar";
import { AccountingMain } from "./workspace";

export default {
  manifest,
  Icon: OtterAccountingIcon,
  modules: [
    {
      id: "accounting",
      Icon: AccountingGlyph,
      Sidebar: AccountingSidebar,
      Settings: OtterAccountingSettingsPane,
      Main: AccountingMain,
    },
  ],
  messageActions: [
    {
      id: "otter-accounting:send",
      label: "Send to Accounting",
      menuLabel: "Send to Accounting…",
      Icon: ReceiptTextIcon,
      run: (email) => openDialog({ type: "send", email }),
    },
  ],
  commands,
  Dialogs: OtterAccountingDialogs,
  paletteSearch,
} satisfies UiExtension;
