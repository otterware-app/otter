import { useReduceMotion } from "@otter/ui-native/accessibility";
import { bubbleColors } from "@otter/ui-native/components/bubble";
import { useTheme } from "@otter/ui-native/theme";
import { useEffect } from "react";
import { View } from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

/** The agent writing: three dots in its bubble. */
export function TypingBubble() {
  const theme = useTheme();
  const reduce = useReduceMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (reduce) return;
    t.set(withRepeat(withTiming(1, { duration: 1200, easing: linear }), -1, false));
    return () => cancelAnimation(t);
  }, [reduce, t]);
  return (
    <View
      accessible
      accessibilityLabel="Writing"
      style={{
        alignSelf: "flex-start",
        flexDirection: "row",
        gap: 5,
        height: 36,
        paddingHorizontal: 14,
        alignItems: "center",
        borderRadius: 18,
        backgroundColor: bubbleColors(theme).incoming,
      }}
    >
      {DOTS.map((dot) => (
        <Dot key={dot} t={t} dot={dot} color={theme.colors.mutedForeground} />
      ))}
    </View>
  );
}

const DOTS = [0, 1, 2];

function linear(t: number) {
  "worklet";
  return t;
}

function Dot({ t, dot, color }: { t: SharedValue<number>; dot: number; color: string }) {
  const style = useAnimatedStyle(() => ({
    opacity: 0.35 + 0.65 * Math.max(0, Math.sin(t.get() * 2 * Math.PI - dot * 0.7)),
  }));
  return (
    <Animated.View
      style={[{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: color }, style]}
    />
  );
}
