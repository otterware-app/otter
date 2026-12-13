import type { Conversation } from "../../client/chat-store.ts";
import type { FlashListRef } from "@shopify/flash-list";
import { useIsFocused } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { Keyboard, type LayoutChangeEvent, type NativeScrollEvent } from "react-native";
import { useSharedValue } from "react-native-reanimated";

import { onChatReopened } from "@otter/otter-agents-mobile/extension-kit/frame/navigation";
import type { ComposerPosition } from "./composer-panel.ts";
import type { TranscriptItemData } from "./transcript-items.ts";
import { turnOffset } from "./transcript-position.ts";
import type { TranscriptFind } from "./use-transcript-find.ts";

/** The transcript is scrolled all the way down, give or take a few points. */
const atBottom = ({
  contentOffset,
  contentSize,
  contentInset,
  layoutMeasurement,
}: NativeScrollEvent) =>
  contentSize.height + (contentInset?.bottom ?? 0) - contentOffset.y - layoutMeasurement.height <
  24;

const FIND_BAR = 56;
export function useTranscriptScroll(
  chat: Conversation,
  find: TranscriptFind,
  keyboard: ComposerPosition,
) {
  const { finding, index, foundId, animated } = find;
  const { covered, padding, bottom, footerHeight } = keyboard;
  const headerHeight = useHeaderHeight();
  const focused = useIsFocused();
  const list = useRef<FlashListRef<TranscriptItemData>>(null);
  const viewport = useRef(0);
  const atEnd = useSharedValue(true);
  // What's written keeps the end in view until you scroll away from it, and again once you're
  // back. Not FlashList's autoscroll: the flag it sets near the end outlives the drag that leaves it.
  const following = useRef(true);
  const dragging = useRef(false);
  const settle = (e: { nativeEvent: NativeScrollEvent }) => {
    if (!dragging.current) return;
    dragging.current = false;
    following.current = atBottom(e.nativeEvent);
  };
  const jump = useCallback(() => {
    following.current = true;
    list.current?.scrollToEnd({ animated: true });
  }, []);
  useEffect(
    () =>
      onChatReopened((id) => {
        if (id === chat.id) jump();
      }),
    [chat.id, jump],
  );
  const followLatest = useCallback(() => {
    if (focused && following.current && !finding) list.current?.scrollToEnd({ animated: false });
  }, [focused, finding]);
  const footerFrame = useRef<number | null>(null);
  const cancelFooterFrame = useCallback(() => {
    if (footerFrame.current !== null) cancelAnimationFrame(footerFrame.current);
    footerFrame.current = null;
  }, []);
  useEffect(() => {
    if (!focused || finding) cancelFooterFrame();
    return cancelFooterFrame;
  }, [cancelFooterFrame, focused, finding]);
  const measureFooter = ({ nativeEvent }: LayoutChangeEvent) => {
    footerHeight.set(nativeEvent.layout.height);
    cancelFooterFrame();
    footerFrame.current = requestAnimationFrame(followLatest);
  };
  const footer = useMemo(
    () => ({
      height: padding,
      bottom,
      onEnd: (visible: boolean) => {
        "worklet";
        atEnd.set(visible);
      },
    }),
    [padding, bottom, atEnd],
  );

  useEffect(() => {
    if (!focused || !finding || !foundId || index < 0) return;
    let active = true;
    const reveal = (animate: boolean) => {
      if (!active || dragging.current) return;
      const ref = list.current;
      const layout = ref?.getLayout(index);
      if (!ref || !layout) return;
      const offset = ref.getAbsoluteLastScrollOffset();
      const y = turnOffset({
        top: ref.getFirstItemOffset() + layout.y,
        height: layout.height,
        offset,
        above: headerHeight + FIND_BAR,
        bottom: viewport.current - covered(),
      });
      if (y !== offset)
        ref.scrollToOffset({ offset: y, animated: animate, skipFirstItemOffset: true });
    };
    const correct = () => reveal(false);
    let layoutFrame: number | undefined;
    // The fold containing a match expands first. FlashList measures it in the following frame.
    const frame = requestAnimationFrame(() => {
      layoutFrame = requestAnimationFrame(() => {
        const ref = list.current;
        if (!active || !ref || dragging.current) return;
        following.current = false;
        if (ref.getLayout(index)?.isHeightMeasured) reveal(animated);
        else void ref.scrollToIndex({ index, animated: false }).then(correct, correct);
      });
    });
    const keyboardShown = Keyboard.addListener("keyboardDidShow", correct);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      if (layoutFrame !== undefined) cancelAnimationFrame(layoutFrame);
      keyboardShown.remove();
    };
  }, [focused, finding, foundId, index, animated, covered, headerHeight]);

  const arrived = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!focused || finding || !foundId || arrived.current === foundId || !chat.loaded) return;
    const timer = setTimeout(() => {
      const ref = list.current;
      if (!ref || dragging.current) return;
      arrived.current = foundId;
      following.current = false;
      void ref.scrollToIndex({ index, animated: true, viewPosition: 0.5 }).catch(() => {
        // A replaced or removed chat can lose the target while FlashList measures it.
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [focused, finding, foundId, index, chat.loaded]);

  return {
    atEnd,
    jump,
    measureFooter,
    footer,
    headerHeight,
    listProps: {
      ref: list,
      onLayout: (e: LayoutChangeEvent) => {
        viewport.current = e.nativeEvent.layout.height;
      },
      scrollIndicatorInsets: { top: headerHeight },
      contentContainerStyle: { paddingTop: headerHeight + 12 + (finding ? FIND_BAR : 0) },
      onLoad: followLatest,
      onContentSizeChange: followLatest,
      onScrollBeginDrag: () => {
        dragging.current = true;
        following.current = false;
      },
      onScrollEndDrag: (e: { nativeEvent: NativeScrollEvent }) => {
        if (!e.nativeEvent.velocity?.y) settle(e);
      },
      onMomentumScrollEnd: settle,
    },
  };
}
export type TranscriptScrollState = ReturnType<typeof useTranscriptScroll>;
