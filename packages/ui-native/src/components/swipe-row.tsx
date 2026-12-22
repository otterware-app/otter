import { useLayoutEffect, useState, type ReactNode } from "react";
import { Pressable, View, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  type AnimatedStyle,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { haptics } from "../haptics.ts";
import { alpha, useTheme } from "../theme.ts";
import { Icon, type IconName } from "./icon.tsx";
import { Text } from "./text.tsx";

export type SwipeAction = {
  title: string;
  icon: IconName;
  /** Its color once armed: a hex color. */
  tint: string;
  onPerform: () => void;
};

/** How far to pull before letting go runs the action. */
const armedAt = (width: number) => {
  "worklet";
  return Math.min(width * 0.35, 150);
};

/** How wide each of several actions is once they're showing, as a List's swipe buttons. */
const BUTTON_WIDTH = 74;
const ROW_RADIUS = 28;

/** Black or white, whichever reads on the color. */
function contrasting(hex: string): string {
  const channel = (at: number) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.179 ? "#000000" : "#ffffff";
}

const listOf = (actions: SwipeAction | SwipeAction[] | undefined) =>
  actions === undefined ? [] : Array.isArray(actions) ? actions : [actions];

/** Where the row whose actions are showing is: another one opening closes it, as a List does. */
let openRow: SharedValue<number> | null = null;

const settle = (at: SharedValue<number>, to = 0, delay = 0) => {
  "worklet";
  at.set(withDelay(delay, withSpring(to, { duration: 400, dampingRatio: 0.8 })));
};

const openWidth = (actions: SwipeAction[]) => {
  const staysOpenOnButtons = actions.length > 1;
  return staysOpenOnButtons ? actions.length * BUTTON_WIDTH : 0;
};

type Side = "leading" | "trailing";

function ActionButtons({
  actions,
  fromLeading,
  uncovered,
  close,
}: {
  actions: SwipeAction[];
  fromLeading: boolean;
  uncovered: AnimatedStyle<ViewStyle>;
  close: () => void;
}) {
  return (
    <Animated.View
      style={[
        {
          position: "absolute",
          top: 0,
          bottom: 0,
          [fromLeading ? "left" : "right"]: 0,
          flexDirection: fromLeading ? "row" : "row-reverse",
        },
        uncovered,
      ]}
    >
      {actions.map((action) => (
        <Pressable
          key={action.title}
          accessibilityRole="button"
          onPress={() => {
            close();
            action.onPerform();
          }}
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            gap: 4,
            overflow: "hidden",
            backgroundColor: action.tint,
          }}
        >
          <Icon name={action.icon} size={18} tint={contrasting(action.tint)} />
          <Text
            size="xs"
            weight="medium"
            style={{ color: contrasting(action.tint) }}
            numberOfLines={1}
          >
            {action.title}
          </Text>
        </Pressable>
      ))}
    </Animated.View>
  );
}

function ActionPill({
  action,
  armed,
  fromLeading,
  square,
}: {
  action: SwipeAction;
  armed: boolean;
  fromLeading: boolean;
  square: boolean;
}) {
  const { colors } = useTheme();
  const inset = square ? 0 : 12;
  const radius = square ? 0 : ROW_RADIUS;
  const edge: ViewStyle = fromLeading
    ? { left: inset, right: 0, borderTopLeftRadius: radius, borderBottomLeftRadius: radius }
    : { left: 0, right: inset, borderTopRightRadius: radius, borderBottomRightRadius: radius };
  const foreground = armed ? contrasting(action.tint) : colors.mutedForeground;
  return (
    <View
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 22,
        backgroundColor: armed ? action.tint : alpha(colors.foreground, 0.08),
        justifyContent: fromLeading ? "flex-start" : "flex-end",
        ...edge,
      }}
    >
      {fromLeading ? <Icon name={action.icon} tint={foreground} /> : null}
      <Text weight="medium" style={{ color: foreground }} numberOfLines={1}>
        {action.title}
      </Text>
      {fromLeading ? null : <Icon name={action.icon} tint={foreground} />}
    </View>
  );
}

/**
 * Linear's swipe: the row follows the finger and rounds off on the side
 * it uncovers, over a grey pill with the action. Past the threshold the pill takes the action's
 * color, with a haptic; let go there and it runs, short of it and the row springs back. Only a
 * horizontal pan starts it, so the list keeps scrolling. `square`: a full-width row, its pill
 * flush with the screen's edge.
 *
 * Several actions a side (an array) are SwiftUI's `swipeActions`: let go partway and the row stays
 * open on its buttons, in their colors, the first at the edge; pull on past them and the first
 * runs, as `allowsFullSwipe`.
 *
 * `item`: what the row shows, in a list that reuses rows (FlashList). A row whose action ran stays
 * out until the list gives it another item, which it shows closed, so the row it took out doesn't
 * come back first; it comes back on its own only if it is still there a moment later.
 */
export function SwipeRow({
  leading,
  trailing,
  square = false,
  item,
  children,
}: {
  leading?: SwipeAction | SwipeAction[];
  trailing?: SwipeAction | SwipeAction[];
  square?: boolean;
  item?: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  const leadingActions = listOf(leading);
  const trailingActions = listOf(trailing);
  const width = useSharedValue(0);
  const offset = useSharedValue(0);
  const start = useSharedValue(0);
  const dragging = useSharedValue(false);
  const committing = useSharedValue(false);
  const [side, setSide] = useState<Side | null>(null);
  const [armed, setArmed] = useState(false);
  const [opened, setOpened] = useState(false);
  const hasLeading = leadingActions.length > 0;
  const hasTrailing = trailingActions.length > 0;
  const leadingOpen = openWidth(leadingActions);
  const trailingOpen = openWidth(trailingActions);
  const reused = item !== undefined;

  useLayoutEffect(() => {
    offset.set(0);
    committing.set(false);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Closes the row for each item a list gives it.
  }, [item, offset, committing]);

  const perform = (which: Side) =>
    (which === "leading" ? leadingActions : trailingActions)[0]?.onPerform();

  const close = () => settle(offset);
  const markOpened = (open: boolean) => {
    setOpened(open);
    if (open) {
      if (openRow && openRow !== offset) settle(openRow);
      openRow = offset;
    } else if (openRow === offset) openRow = null;
  };

  /** Where letting go runs the first action: past the buttons, when there are some. */
  const fullAt = (opens: number) => {
    "worklet";
    return opens > 0 ? Math.max(armedAt(width.get()), opens + 48) : armedAt(width.get());
  };

  useAnimatedReaction(
    () => {
      const at = offset.get();
      const opens = at > 0 ? leadingOpen : trailingOpen;
      return {
        side: at > 0 ? "leading" : at < 0 ? "trailing" : null,
        armed: width.get() > 0 && at !== 0 && Math.abs(at) >= fullAt(opens),
        opened: at !== 0,
      };
    },
    (now, before) => {
      if (now.side !== before?.side) scheduleOnRN(setSide, now.side as typeof side);
      if (now.opened !== before?.opened) scheduleOnRN(markOpened, now.opened);
      if (now.armed !== before?.armed) {
        scheduleOnRN(setArmed, now.armed);
        if (now.armed && dragging.get()) scheduleOnRN(haptics.impact);
      }
    },
  );

  const pan = usePanGesture({
    activeOffsetX: [-10, 10],
    failOffsetY: [-10, 10],
    maxPointers: 1,
    enabled: hasLeading || hasTrailing,
    onActivate: () => {
      "worklet";
      dragging.set(!committing.get());
      start.set(offset.get());
    },
    onUpdate: (event) => {
      "worklet";
      if (!dragging.get()) return;
      const max = hasLeading ? width.get() : 0;
      const min = hasTrailing ? -width.get() : 0;
      offset.set(Math.min(Math.max(start.get() + event.translationX, min), max));
    },
    onDeactivate: (event) => {
      "worklet";
      if (!dragging.get()) return;
      dragging.set(false);
      const direction = offset.get() > 0 ? 1 : -1;
      const opens = direction > 0 ? leadingOpen : trailingOpen;
      const pulled = Math.abs(offset.get());
      const outward = event.velocityX * direction;
      const commits = width.get() > 0 && pulled >= fullAt(opens) && outward > -400;
      if (!commits) {
        const stays = opens > 0 && pulled >= opens / 2 && outward > -400;
        settle(offset, stays ? direction * opens : 0);
        return;
      }
      committing.set(true);
      offset.set(
        withTiming(direction * width.get(), { duration: 220 }, (finished) => {
          if (!finished) return;
          scheduleOnRN(perform, direction > 0 ? "leading" : "trailing");
          if (reused) settle(offset, 0, 700);
          else offset.set(0);
          committing.set(false);
        }),
      );
    },
  });

  const radius = square ? 0 : ROW_RADIUS;

  const rowStyle = useAnimatedStyle(() => {
    const edge = Math.min(Math.abs(offset.get()), radius);
    const fromLeading = offset.get() > 0;
    return {
      transform: [{ translateX: offset.get() }],
      borderTopLeftRadius: fromLeading ? edge : 0,
      borderBottomLeftRadius: fromLeading ? edge : 0,
      borderTopRightRadius: offset.get() < 0 ? edge : 0,
      borderBottomRightRadius: offset.get() < 0 ? edge : 0,
    };
  });
  const uncovered = useAnimatedStyle(() => ({ width: Math.abs(offset.get()) }));

  const fromLeading = side === "leading";
  const uncoveredActions = side === null ? [] : fromLeading ? leadingActions : trailingActions;
  const [first] = uncoveredActions;
  const all = [...leadingActions, ...trailingActions];

  return (
    <View
      style={{ overflow: "hidden" }}
      onLayout={(event: LayoutChangeEvent) => {
        width.set(event.nativeEvent.layout.width);
      }}
      accessibilityActions={all.map((a) => ({ name: a.title, label: a.title }))}
      onAccessibilityAction={(event) =>
        all.find((a) => a.title === event.nativeEvent.actionName)?.onPerform()
      }
    >
      {uncoveredActions.length > 1 ? (
        <ActionButtons
          actions={armed ? uncoveredActions.slice(0, 1) : uncoveredActions}
          fromLeading={fromLeading}
          uncovered={uncovered}
          close={close}
        />
      ) : first ? (
        <ActionPill action={first} armed={armed} fromLeading={fromLeading} square={square} />
      ) : null}
      <GestureDetector gesture={pan}>
        <Animated.View
          style={[{ overflow: "hidden", backgroundColor: theme.colors.canvas }, rowStyle]}
        >
          {children}
          {opened ? (
            <Pressable
              onPress={close}
              accessibilityElementsHidden
              style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
            />
          ) : null}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}
