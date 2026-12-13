import { lazy } from "react";
import type { UiExtension } from "@otter/otter-web/extension-kit";
import { OtterMailIcon } from "@otter/otter-web/extension-kit/shell/app-icons";
import { manifest } from "../manifest";
import { MailSidebar } from "./mail-sidebar";
import signInCodes from "./sign-in-codes";

export default {
  mailFeatures: [signInCodes],
  manifest,
  modules: [
    {
      id: "mail",
      mode: "mail",
      open: ({ resumeMail }) => resumeMail(),
      Appearance: lazy(() =>
        import("./settings/message-list-settings").then((m) => ({
          default: m.MessageListSettings,
        })),
      ),
      Settings: lazy(() => import("./settings/pane").then((m) => ({ default: m.MailPane }))),
      Icon: OtterMailIcon,
      Sidebar: MailSidebar,
    },
  ],
} satisfies UiExtension;
