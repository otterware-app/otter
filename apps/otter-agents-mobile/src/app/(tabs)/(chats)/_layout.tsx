import { Stack } from "expo-router";

import { ASK_OPEN_DURATION, finishAskPush } from "../../../frame/ask-morph.tsx";
import { cover, sheet } from "../../../frame/stack-options.ts";
import { TabStack } from "../../../frame/tab-stack.tsx";

export const unstable_settings = { anchor: "index" };

function fromAsk(params: object | undefined) {
  return params && "entrance" in params && params.entrance === "ask";
}

export default function ChatsStack() {
  return (
    <TabStack
      tab="chats"
      root="index"
      presented={{
        sessions: sheet(),
        "agents/[id]/details": sheet([0.5, 1]),
        "agents/[id]/model": sheet(),
        "agents/[id]/queue": sheet([0.65, 1]),
        "agents/[id]/background": sheet([0.5, 1]),
        "agents/[id]/received": sheet([0.5, 1]),
        "agents/[id]/browser": cover,
      }}
    >
      <Stack.Screen
        name="agents/[id]/index"
        options={({ route }) =>
          fromAsk(route.params) ? { animation: "fade", animationDuration: ASK_OPEN_DURATION } : {}
        }
        listeners={({ navigation, route }) => ({
          transitionEnd: ({ data }) => {
            // The native stack reads the destination's animation again when popping it.
            if (!data.closing && fromAsk(route.params)) {
              const params = route.params;
              if (params && "id" in params && typeof params.id === "string")
                finishAskPush(params.id);
              navigation.setParams({ entrance: undefined });
            }
          },
        })}
      />
    </TabStack>
  );
}
