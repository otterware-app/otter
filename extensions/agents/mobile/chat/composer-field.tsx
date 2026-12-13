import { ImagePaste } from "@otter/mobile/image-paste";
import { Glass } from "@otter/ui-native/components/glass";
import { Icon } from "@otter/ui-native/components/icon";
import { typeStyle, useTheme } from "@otter/ui-native/theme";
import { useLocalSearchParams } from "expo-router";
import { use, useEffect, useRef, useState, type ComponentRef, type RefObject } from "react";
import {
  Keyboard,
  Pressable,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";

import { AgentAvatar } from "@otter/otter-agents-mobile/extension-kit/agents/agent-avatar";
import {
  measurePill,
  setAskMorphTarget,
  useAskMorph,
} from "@otter/otter-agents-mobile/extension-kit/frame/ask-morph";
import { useScreenFocus } from "@otter/otter-agents-mobile/extension-kit/frame/use-screen-focus";
import type { ChatAgent } from "./chat-agent.ts";
import { CONTROL_SIZE, ComposerPanelContext } from "./composer-panel.ts";
import type { ComposerFiles } from "./use-composer-files.ts";

const LINE = 22;
const INPUT_PADDING_Y = 12;

export function ComposerField({
  input,
  agent,
  morph,
  draft,
  onChange,
  onClearSkill,
  onModel,
  paste,
}: {
  input: RefObject<ComponentRef<typeof TextInput> | null>;
  agent: ChatAgent;
  morph: ReturnType<typeof useAskMorph.getState>["morph"];
  draft: string;
  onChange: (value: string) => void;
  onClearSkill?: () => void;
  onModel?: () => void;
  paste: ComposerFiles["paste"];
}) {
  const theme = useTheme();
  const { focusComposer } = useLocalSearchParams<{ focusComposer?: string }>();
  const pill = useRef<ComponentRef<typeof View>>(null);
  const { fontScale } = useWindowDimensions();
  const empty = draft === "";
  const panelFocus = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [focusOnOpen] = useState(focusComposer !== "manual" && agent.blank && agent.convo?.loaded);
  const { open: panel, setOpen: setPanel } = use(ComposerPanelContext);
  const focus = useScreenFocus();
  const frame = useRef<number | null>(null);
  useEffect(() => {
    if (!morph) return;
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, [morph]);
  useEffect(() => {
    if (!panel) return;
    return () => clearTimeout(panelFocus.current);
  }, [panel]);
  const measure = () => {
    const view = pill.current;
    if (!view || !morph) return;
    measurePill(view, (bounds) => {
      if (!bounds || pill.current !== view) return;
      const accepted = setAskMorphTarget(morph, {
        bounds,
        model: onModel ? { agent: agent.id ?? null, gatewayAgent: agent.gatewayAgent } : null,
      });
      if (!accepted) return;
      const session = focus.current;
      frame.current = requestAnimationFrame(() => {
        if (focus.current && !session?.aborted && useAskMorph.getState().morph === morph)
          input.current?.focus();
      });
    });
  };
  const onFocus = () => {
    clearTimeout(panelFocus.current);
    const session = focus.current;
    if (!panel || !session) return;
    // A hardware keyboard can focus the input without a keyboardDidShow event.
    panelFocus.current = setTimeout(() => {
      if (!session.aborted && input.current?.isFocused() && !Keyboard.isVisible()) setPanel(false);
    }, 600);
  };

  return (
    <Glass
      shape={{ radius: 23 }}
      interactive
      style={{
        flex: 1,
        minHeight: CONTROL_SIZE,
        flexDirection: "row",
        alignItems: empty ? "center" : "flex-end",
        opacity: morph ? 0 : 1,
      }}
    >
      {morph ? (
        <View
          ref={pill}
          collapsable={false}
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          onLayout={measure}
        />
      ) : null}
      <ImagePaste style={{ flex: 1, flexDirection: "row" }} {...paste}>
        <TextInput
          ref={input}
          autoFocus={focusOnOpen}
          value={draft}
          onChangeText={onChange}
          onFocus={onFocus}
          onBlur={() => clearTimeout(panelFocus.current)}
          onKeyPress={(e) => {
            if (e.nativeEvent.key === "Backspace" && empty) onClearSkill?.();
          }}
          placeholder="Message"
          placeholderTextColor={theme.colors.mutedForeground}
          accessibilityLabel={empty ? undefined : "Message"}
          multiline
          selectionColor={theme.colors.ring}
          style={[
            typeStyle(theme, "base"),
            {
              flex: 1,
              color: theme.colors.foreground,
              lineHeight: LINE,
              // The native multiline measurement can outlive a cleared draft.
              height: empty ? Math.ceil(LINE * fontScale) + INPUT_PADDING_Y * 2 : undefined,
              maxHeight: LINE * 6 + INPUT_PADDING_Y * 2,
              paddingLeft: 16,
              paddingVertical: INPUT_PADDING_Y,
            },
          ]}
        />
      </ImagePaste>
      {onModel ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={agent.blank ? "Agent and model" : "Model"}
          onPress={onModel}
          style={{
            minHeight: CONTROL_SIZE,
            paddingLeft: 6,
            paddingRight: 12,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
          }}
        >
          <AgentAvatar agent={agent.id} gatewayAgent={agent.gatewayAgent} size={18} />
          <Icon name="chevron.up.chevron.down" size={9} weight="semibold" color="mutedForeground" />
        </Pressable>
      ) : (
        <View style={{ width: 12, height: CONTROL_SIZE }} />
      )}
    </Glass>
  );
}
