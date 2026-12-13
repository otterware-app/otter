import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";

export function Centered({ children }: { children: ReactNode }) {
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ flexGrow: 1, justifyContent: "center", alignItems: "center" }}
    >
      {children}
    </ScrollView>
  );
}

export function Truncated() {
  const theme = useTheme();
  return (
    <View style={{ backgroundColor: theme.colors.card, paddingHorizontal: 16, paddingVertical: 8 }}>
      <Text size="body" color="mutedForeground">
        Only the beginning is shown here. Open it in Otter Drive for the rest.
      </Text>
    </View>
  );
}

export function LoadingPreview() {
  return (
    <Centered>
      <Spinner />
    </Centered>
  );
}

export function PreviewProblem({
  title,
  description,
  retry,
}: {
  title: string;
  description?: string;
  retry?: () => void;
}) {
  return (
    <Centered>
      <EmptyState
        icon="doc.questionmark"
        title={title}
        description={description}
        actions={retry ? <Button title="Retry" variant="secondary" onPress={retry} /> : undefined}
      />
    </Centered>
  );
}
