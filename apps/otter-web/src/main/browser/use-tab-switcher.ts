import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { onBrowser } from "@otter/browser/ui/bridge";
import { selectTab, useBrowser } from "@otter/browser/ui/store";
import { useHandlers } from "@otter/client/use-latest";
import { useCommandHandlers } from "../keybindings/dispatch";
import type { FullView } from "./browser-tab-strip";
import { HOME, remainingChoices, stepTabs, stripIds, type Switching } from "./tab-switching";
import { useTabFocus } from "./use-tab-focus";

export function useTabSwitcher({
  visible,
  full,
  chatId,
  open,
  recent,
}: {
  visible: boolean;
  full: FullView | null;
  chatId?: string;
  open: string[];
  recent: RefObject<string[]>;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const focusTab = useTabFocus(visible);
  const [switching, setSwitching] = useState<Switching | null>(null);
  // Control can come up before React draws the strip.
  const choice = useRef<Switching | null>(null);
  const show = useCallback((next: Switching | null) => {
    choice.current = next;
    setSwitching(next);
  }, []);
  const openNow = () => stripIds(useBrowser.getState().tabs, chatId, Boolean(full));
  const { step, pick, cancel } = useHandlers({
    step(back: boolean) {
      if (!visible) return false;
      const next = stepTabs(choice.current, recent.current, openNow(), back);
      show(next);
      return Boolean(next);
    },
    pick(id = choice.current?.selectedId) {
      if (!visible || !choice.current) return;
      const current = remainingChoices(choice.current, openNow());
      show(null);
      if (!id || !current?.order.includes(id)) return;
      if (id === HOME) {
        full?.onShowHome();
      } else {
        selectTab(id);
        full?.onShowPage();
        focusTab(id);
      }
    },
    cancel() {
      if (choice.current) show(null);
    },
  });

  useLayoutEffect(() => {
    const next = visible ? remainingChoices(choice.current, open) : null;
    if (next !== choice.current) show(next);
  }, [visible, open, show]);

  const inBrowser = (event: KeyboardEvent) =>
    Boolean(choice.current || full) ||
    (event.target instanceof Element &&
      (Boolean(panelRef.current?.contains(event.target)) ||
        Boolean(event.target.closest("[data-browser-page]"))));

  useCommandHandlers(
    visible
      ? {
          "tab.previous": (event) => inBrowser(event) && step(false),
          "tab.switchBack": (event) => inBrowser(event) && step(true),
        }
      : {},
  );

  useLayoutEffect(() => {
    if (!visible) return;
    const offStep = onBrowser("browser:switchTabs", ({ back }) => step(back === true));
    const offPick = onBrowser("browser:switchTabsDone", () => pick());
    const keyUp = (event: KeyboardEvent) => {
      if (event.key === "Control") pick();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && choice.current) {
        event.preventDefault();
        cancel();
      }
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("keyup", keyUp, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      offStep();
      offPick();
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keyup", keyUp, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [visible, step, pick, cancel]);
  return { panelRef, switching, pick };
}
