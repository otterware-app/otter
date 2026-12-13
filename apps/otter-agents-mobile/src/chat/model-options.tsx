import { Button as MenuButton, Host, Menu, RNHostView } from "@expo/ui/swift-ui";
import { accessibilityLabel, buttonStyle } from "@expo/ui/swift-ui/modifiers";
import type { AgentSettingsPatch, ProviderModelOption } from "@otter/client/agents/api";
import { composerControls } from "@otter/client/agents/composer";
import { currentChoice, runtimeModeOf } from "@otter/client/agents/model-picker";
import { Icon } from "@otter/ui-native/components/icon";
import { Separator } from "@otter/ui-native/components/separator";
import { Switch } from "@otter/ui-native/components/switch";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { Fragment } from "react";
import { View } from "react-native";

import { ModelGroup } from "./model-rows.tsx";

export function ModelOptions({
  providerId,
  controls,
  update,
}: {
  providerId: string;
  controls: ReturnType<typeof composerControls>;
  update: (patch: AgentSettingsPatch) => void;
}) {
  const theme = useTheme();
  if (!controls.traitOptions.length && !controls.runtimeMode) return null;
  return (
    <ModelGroup header="Options">
      <View
        style={{
          backgroundColor: theme.colors.card,
          borderRadius: 14,
          borderCurve: "continuous",
        }}
      >
        {controls.runtimeMode ? (
          <ChoiceRow
            title="Mode"
            value={runtimeModeOf(controls.runtimeMode, controls.runtimeModes).label}
            choices={controls.runtimeModes.map((m) => ({ id: m.value, label: m.label }))}
            onChoose={(value) => update({ [providerId]: { runtimeMode: value } })}
          />
        ) : null}
        {controls.traitOptions.map((option, index) => (
          <Fragment key={option.id}>
            {index > 0 || controls.runtimeMode ? <Separator inset={16} /> : null}
            <OptionRow
              option={option}
              value={controls.traitValues[option.id]}
              onChange={(value) => update({ [providerId]: { [option.id]: value } })}
            />
          </Fragment>
        ))}
      </View>
    </ModelGroup>
  );
}

/** A model's option: Fast as a switch, the rest a choice from the system's menu of them. */
function OptionRow({
  option,
  value,
  onChange,
}: {
  option: ProviderModelOption;
  value: string;
  onChange: (value: string) => void;
}) {
  const chosen = currentChoice(option, value);
  const fast = option.choices.find((c) => c.label === "Fast");
  if (option.id === "serviceTier" && fast) {
    const standard = option.choices.find((c) => c.id !== fast.id);
    return (
      <View
        style={{ minHeight: 46, paddingHorizontal: 16, flexDirection: "row", alignItems: "center" }}
      >
        <Text size="base" style={{ flex: 1 }}>
          Fast
        </Text>
        <Switch
          accessibilityLabel="Fast"
          value={chosen === fast.id}
          onValueChange={(on) => onChange(on ? fast.id : (standard?.id ?? ""))}
        />
      </View>
    );
  }
  return (
    <ChoiceRow
      title={option.label}
      value={option.choices.find((c) => c.id === chosen)?.label ?? ""}
      choices={option.choices}
      onChoose={onChange}
    />
  );
}

function ChoiceRow<T extends string>({
  title,
  value,
  choices,
  onChoose,
}: {
  title: string;
  value: string;
  choices: { id: T; label: string }[];
  onChoose: (id: T) => void;
}) {
  const theme = useTheme();
  return (
    <Host matchContents={{ vertical: true }} colorScheme={theme.scheme}>
      <Menu
        modifiers={[buttonStyle("plain"), accessibilityLabel(`${title}, ${value}`)]}
        label={
          <RNHostView matchContents={{ vertical: true }}>
            <View
              style={{
                minHeight: 46,
                paddingLeft: 16,
                paddingRight: 12,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
              }}
            >
              <Text size="base" style={{ flex: 1 }}>
                {title}
              </Text>
              <Text size="base" color="mutedForeground">
                {value}
              </Text>
              <Icon
                name="chevron.up.chevron.down"
                size={12}
                weight="semibold"
                color="mutedForeground"
              />
            </View>
          </RNHostView>
        }
      >
        {choices.map((choice) => (
          <MenuButton
            key={choice.id}
            label={choice.label}
            systemImage={choice.label === value ? "checkmark" : undefined}
            onPress={() => onChoose(choice.id)}
          />
        ))}
      </Menu>
    </Host>
  );
}
