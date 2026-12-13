import { modelKey } from "../../client/model-prefs.ts";
import { Button } from "@otter/ui-native/components/button";
import { Glass } from "@otter/ui-native/components/glass";
import { Icon } from "@otter/ui-native/components/icon";
import { Sheet, SHEET_HEADER_HEIGHT } from "@otter/ui-native/components/sheet";
import { Text } from "@otter/ui-native/components/text";
import { typeStyle, useTheme } from "@otter/ui-native/theme";
import { router, useLocalSearchParams } from "expo-router";
import { Fragment, useState } from "react";
import { RefreshControl, ScrollView, TextInput, View } from "react-native";

import { AgentAvatar } from "@otter/otter-agents-mobile/extension-kit/agents/agent-avatar";
import { useRefreshAgents } from "@otter/otter-agents-mobile/extension-kit/agents/use-refresh-agents";
import { ModelOptions } from "./model-options.tsx";
import { AgentRow, ModelGroup, ModelRow } from "./model-rows.tsx";
import { useModelPicker } from "./use-model-picker.ts";

/** The maker's mark for a group of models, where the app has it: Anthropic's Claude, OpenAI's. */
const MAKERS: Record<string, string> = { anthropic: "claude", openai: "codex" };

export function ModelSheet() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const theme = useTheme();
  const [query, setQuery] = useState("");
  const {
    chat,
    current,
    controls,
    prefs,
    items,
    favorites,
    groups,
    offered,
    pickAgent,
    pickModel,
    update,
  } = useModelPicker(id, query);
  const refresh = useRefreshAgents(chat.blank ? undefined : current?.id);
  return (
    <Sheet
      title={chat.blank ? "Agent and model" : "Model"}
      onDone={() => router.back()}
      scrolls={false}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        alwaysBounceVertical
        scrollIndicatorInsets={{ top: SHEET_HEADER_HEIGHT }}
        contentContainerStyle={{ paddingTop: SHEET_HEADER_HEIGHT + 8, paddingBottom: 32, gap: 18 }}
        refreshControl={<RefreshControl {...refresh} />}
      >
        <Glass
          interactive
          style={{
            height: 44,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 14,
          }}
        >
          <Icon name="magnifyingglass" size={17} color="mutedForeground" />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Find an agent or model"
            placeholderTextColor={theme.colors.mutedForeground}
            accessibilityLabel="Find an agent or model"
            autoCorrect={false}
            clearButtonMode="while-editing"
            returnKeyType="search"
            selectionColor={theme.colors.ring}
            style={[typeStyle(theme, "lg"), { flex: 1, color: theme.colors.foreground }]}
          />
        </Glass>
        {!offered ? (
          <View style={{ alignItems: "center", gap: 8, paddingHorizontal: 14, paddingTop: 40 }}>
            <Text size="xl" weight="semibold">
              No agents yet
            </Text>
            <Text size="md" color="mutedForeground" style={{ textAlign: "center" }}>
              Chats run on your agents: add Hermes, OpenClaw or varys in Settings › Agents.
            </Text>
            <Button
              variant="primary"
              title="Open Settings"
              style={{ marginTop: 6, alignSelf: "center" }}
              onPress={() => {
                router.back();
                router.navigate("/settings/agents");
              }}
            />
          </View>
        ) : null}
        {favorites.length > 0 ? (
          <ModelGroup header="Favorites" star>
            {favorites.map(({ provider, model }, index) => (
              <ModelRow
                key={modelKey(provider.id, model.slug)}
                first={index === 0}
                last={index === favorites.length - 1}
                provider={provider}
                model={model}
                showAgent
                selected={current?.id === provider.id && provider.model === model.slug}
                starred
                onPick={() => pickModel(provider, model)}
              />
            ))}
          </ModelGroup>
        ) : null}
        {items.length > 0 ? (
          <ModelGroup header="Agent">
            {items.map((item, index) => (
              <AgentRow
                key={item.key}
                first={index === 0}
                last={index === items.length - 1}
                item={item}
                selected={
                  current?.id === item.provider.id &&
                  (item.agent === null || item.agent === chat.gatewayAgent)
                }
                onPick={() => pickAgent(item)}
              />
            ))}
          </ModelGroup>
        ) : null}
        {current && chat.usable && groups.size > 0 ? (
          <ModelGroup header="Model">
            {Array.from(groups, ([group, rows]) => (
              <Fragment key={group}>
                {groups.size > 1 ? (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingHorizontal: 14,
                      paddingTop: 8,
                    }}
                  >
                    {MAKERS[group.toLowerCase()] ? (
                      <AgentAvatar kind={MAKERS[group.toLowerCase()]} size={14} />
                    ) : null}
                    <Text size="xs" weight="medium" color="mutedForeground">
                      {group}
                    </Text>
                  </View>
                ) : null}
                <View>
                  {rows.map((model, index) => (
                    <ModelRow
                      key={model.slug}
                      first={index === 0}
                      last={index === rows.length - 1}
                      provider={current}
                      model={model}
                      selected={current.model === model.slug}
                      starred={prefs.favorites.includes(modelKey(current.id, model.slug))}
                      onPick={() => pickModel(current, model)}
                    />
                  ))}
                </View>
              </Fragment>
            ))}
          </ModelGroup>
        ) : null}
        {current && chat.usable ? (
          <ModelOptions providerId={current.id} controls={controls} update={update} />
        ) : null}
        {!chat.blank && current ? (
          <Text size="body" color="mutedForeground" style={{ paddingHorizontal: 14 }}>
            This chat runs on {current.name}. Start a new chat to switch agents.
          </Text>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
