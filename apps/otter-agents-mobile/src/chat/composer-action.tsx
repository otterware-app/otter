import { Button as MenuButton, Host, Menu, RNHostView } from "@expo/ui/swift-ui";
import { accessibilityLabel, disabled } from "@expo/ui/swift-ui/modifiers";
import { useFollowUpBehavior, type FollowUpBehavior } from "@otter/client/agents/chat-queue";
import { stopRun, useChats } from "@otter/client/agents/chat-store";
import { runCompacting, submitLabel, submitMode } from "@otter/client/agents/composer";
import { phoneTalkAudio } from "@otter/mobile/talk-audio";
import { Glass } from "@otter/ui-native/components/glass";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { haptics } from "@otter/ui-native/haptics";
import { useTheme } from "@otter/ui-native/theme";
import { use } from "react";
import { Keyboard, Pressable, View } from "react-native";

import type { ChatAgent } from "./chat-agent.ts";
import { CONTROL_SIZE, ComposerPanelContext } from "./composer-panel.ts";
import { startVoice } from "./voice-mode.tsx";

export function ComposerAction({
  chatId,
  agent,
  editing,
  hasContent,
  withFiles,
  onSend,
}: {
  chatId: string;
  agent: ChatAgent;
  editing: boolean;
  hasContent: boolean;
  withFiles: boolean;
  onSend: (behavior: FollowUpBehavior) => void;
}) {
  const theme = useTheme();
  const { setOpen: setPanel } = use(ComposerPanelContext);
  const running = useChats((s) => Boolean(s.runs[chatId]));
  const compacting = useChats((s) => runCompacting(s, chatId));
  const followUp = useFollowUpBehavior();
  const steers = Boolean(agent.traits) && !withFiles && !compacting;
  const mode = submitMode({ running, compacting: !steers, followUp, alternate: false });
  const canTalk = phoneTalkAudio && agent.usable && agent.convo?.loaded && agent.provider?.talk;
  if (running && !hasContent && !editing)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Stop agent"
        onPress={() => stopRun(chatId)}
      >
        <Circle icon="stop.fill" iconSize={14} fill={theme.colors.errorSurface} color="error" />
      </Pressable>
    );
  if (canTalk && !running && !hasContent && !editing)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Talk with ${agent.label}`}
        onPress={() => {
          haptics.tap();
          setPanel(false);
          Keyboard.dismiss();
          if (agent.id) startVoice(chatId, agent.id, agent.convo?.sessionId ?? null);
        }}
      >
        <Circle icon="waveform" fill={theme.colors.primary} />
      </Pressable>
    );
  return (
    <SendButton
      icon={
        editing
          ? "checkmark"
          : running
            ? mode === "steer"
              ? "arrow.turn.left.up"
              : "list.number"
            : "arrow.up"
      }
      label={submitLabel(mode, editing)}
      enabled={hasContent}
      menu={running && !editing && steers}
      onSend={onSend}
      followUp={followUp}
    />
  );
}

function Circle({
  icon,
  iconSize = 18,
  fill,
  color = "primaryForeground",
  dim = false,
}: {
  icon: IconName;
  iconSize?: number;
  fill: string;
  color?: "primaryForeground" | "error";
  dim?: boolean;
}) {
  return (
    <Glass
      shape="circle"
      interactive={!dim}
      tint={dim ? undefined : fill}
      style={{
        width: CONTROL_SIZE,
        height: CONTROL_SIZE,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <View style={{ opacity: dim ? 0.35 : 1 }}>
        <Icon
          name={icon}
          size={iconSize}
          weight="semibold"
          color={dim ? "mutedForeground" : color}
        />
      </View>
    </Glass>
  );
}

/** Send; while the agent works, a hold offers queueing or steering this one message (the system's menu, from where the button is). */
function SendButton({
  icon,
  label,
  enabled,
  menu,
  followUp,
  onSend,
}: {
  icon: IconName;
  label: string;
  enabled: boolean;
  menu: boolean;
  followUp: FollowUpBehavior;
  onSend: (behavior: FollowUpBehavior) => void;
}) {
  const theme = useTheme();
  const circle = <Circle icon={icon} fill={theme.colors.primary} dim={!enabled} />;
  if (!menu)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: !enabled }}
        disabled={!enabled}
        onPress={() => onSend(followUp)}
      >
        {circle}
      </Pressable>
    );
  return (
    <Host matchContents style={{ width: CONTROL_SIZE, height: CONTROL_SIZE }}>
      <Menu
        label={
          <RNHostView matchContents>
            <View>{circle}</View>
          </RNHostView>
        }
        onPrimaryAction={() => onSend(followUp)}
        modifiers={[accessibilityLabel(label), disabled(!enabled)]}
      >
        <MenuButton label="Queue" systemImage="list.number" onPress={() => onSend("queue")} />
        <MenuButton
          label="Steer now"
          systemImage="arrow.turn.left.up"
          onPress={() => onSend("steer")}
        />
      </Menu>
    </Host>
  );
}
