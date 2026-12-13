import { lazy } from "react";
import { BROWSER_SPACE } from "@otter/client/places";
import type { UiExtension, ShellMainProps } from "@otter/otter-web/extension-kit";
import { features } from "@otter/otter-web/extension-kit/features";
import { manifest } from "../manifest";
import { BrowserModuleIcon } from "./browser-module-icon";
import { BrowserSidebar } from "./browser-sidebar";
import { BrowserMain } from "./browser-workspace";
import { useBrowser } from "./store";

export default {
  manifest,
  available: () => features.browser,
  modules: [
    {
      id: "browser",
      mode: "browser",
      Settings: lazy(() =>
        import("./browser-settings").then((m) => ({ default: m.BrowserSettingsPane })),
      ),
      space: { kind: "browser", id: BROWSER_SPACE },
      open: ({ go }) => {
        const { activeId } = useBrowser.getState();
        go(activeId ? { location: "tab", item: activeId } : undefined);
      },
      Icon: BrowserModuleIcon,
      Sidebar: BrowserSidebar,
      Main: ({ closeTabs, location, item, go, titleLeading, titleTrailing }: ShellMainProps) => (
        <BrowserMain
          location={location}
          item={item}
          go={go}
          closeTabRef={closeTabs.browserModule}
          titleLeading={titleLeading}
          titleTrailing={titleTrailing}
        />
      ),
    },
  ],
} satisfies UiExtension;
