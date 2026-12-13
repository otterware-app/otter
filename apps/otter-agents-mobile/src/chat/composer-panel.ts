import { createContext, useCallback, useEffect, useMemo, useState } from "react";
import { Keyboard } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { useDerivedValue, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export const COMPOSER_GAP = 7;
export const CONTROL_SIZE = 46;

export const ComposerPanelContext = createContext({
  open: false,
  setOpen: (_open: boolean) => {},
  setHeight: (_height: number) => {},
});

export function useComposerPosition() {
  const { bottom } = useSafeAreaInsets();
  const footerHeight = useSharedValue(bottom);
  const { height, progress } = useReanimatedKeyboardAnimation();
  const [open, setOpenState] = useState(false);
  const [panelHeight, setPanelHeight] = useState(0);
  const keyboardLift = useDerivedValue(() => Math.max(0, -height.get() - bottom * progress.get()));

  const setOpen = useCallback((now: boolean) => {
    setOpenState(now);
    if (now) Keyboard.dismiss();
    else setPanelHeight(0);
  }, []);

  useEffect(() => {
    if (!open) return;
    const shown = Keyboard.addListener("keyboardDidShow", () => setOpen(false));
    return () => shown.remove();
  }, [open, setOpen]);

  const panel = useMemo(() => ({ open, setOpen, setHeight: setPanelHeight }), [open, setOpen]);
  const padding = useDerivedValue(
    () => footerHeight.get() - Math.min(keyboardLift.get(), panelHeight),
  );
  const covered = useCallback(
    () => footerHeight.get() + Math.max(0, keyboardLift.get() - panelHeight),
    [footerHeight, keyboardLift, panelHeight],
  );
  // The tray already lifts the field by its height when it takes the keyboard's place.
  return { bottom, footerHeight, panel, padding, clearance: panelHeight, covered };
}

export type ComposerPosition = ReturnType<typeof useComposerPosition>;
