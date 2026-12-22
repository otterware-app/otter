import { track } from "@otter/client/usage";
import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Spinner } from "@otter/ui-native/components/spinner";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";

import type { ComposeRoute } from "./compose/compose-model.ts";
import { Composer } from "./compose/composer.tsx";
import { useComposeStart } from "./compose/use-compose-start.ts";

const TRACKED_REPLY_KINDS = new Map<unknown, "reply" | "reply_all" | "forward">([
  ["reply", "reply"],
  ["replyAll", "reply_all"],
  ["forward", "forward"],
]);

function useTrackOpened({ mode, draft, recovery }: ComposeRoute) {
  useEffect(() => {
    const kind = TRACKED_REPLY_KINDS.get(mode);
    if (kind) track("reply_opened", { kind });
    else if (!mode && !draft && !recovery) track("compose_opened");
  }, [mode, draft, recovery]);
}

export function ComposeScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<ComposeRoute>();
  useTrackOpened(params);
  const start = useComposeStart(params);
  if (start.status === "loading") {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Spinner />
      </View>
    );
  }
  if (start.status === "failed") {
    return (
      <EmptyState
        icon="square.and.pencil"
        title="Couldn't open the composer"
        description={start.reason}
        actions={
          <Button
            title="Close"
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
          />
        }
      />
    );
  }
  const { key, mailboxes, initial, earlier } = start;
  return <Composer key={key} mailboxes={mailboxes} initial={initial} earlier={earlier} />;
}
