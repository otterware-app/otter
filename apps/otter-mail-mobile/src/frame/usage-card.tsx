import { chooseUsage, track, useUsageChoice } from "@otter/client/usage";
import { Button } from "@otter/ui-native/components/button";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { View } from "react-native";
import { mailFailure } from "@otter/extension-mail/mobile/mail-actions";

import { usageAvailable } from "../core.ts";

let firstRun = false;

/** The welcome screen was shown: a yes from here on is this install's first launch. */
export function sawWelcome(): void {
  firstRun = true;
}

/** Asks once, above the list, until the user says yes or no (Settings changes it later). */
export function UsageCard() {
  const theme = useTheme();
  const choice = useUsageChoice();
  if (!usageAvailable || choice !== null) return null;
  const choose = (yes: boolean) =>
    void chooseUsage(yes, "prompt").then(() => {
      if (yes && firstRun) track("first_launch");
    }, mailFailure);
  return (
    <View style={{ gap: 10, borderRadius: 16, padding: 14, backgroundColor: theme.colors.card }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Icon name="chart.bar" color="mutedForeground" />
        <View style={{ flex: 1, gap: 2 }}>
          <Text size="md" weight="semibold">
            Help improve Otter
          </Text>
          <Text size="body" color="mutedForeground">
            Share anonymous usage, never your mail.
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button
          title="Share"
          variant="secondary"
          style={{ flex: 1 }}
          onPress={() => choose(true)}
        />
        <Button
          title="Don't share"
          variant="secondary"
          style={{ flex: 1 }}
          onPress={() => choose(false)}
        />
      </View>
    </View>
  );
}
