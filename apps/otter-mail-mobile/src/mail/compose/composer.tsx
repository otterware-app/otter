import { agentMarkImage } from "@otter/ui-native/components/agent-mark";
import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Text } from "@otter/ui-native/components/text";
import { typeStyle, useTheme } from "@otter/ui-native/theme";
import { Stack } from "expo-router";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { ScrollView, StyleSheet, TextInput, View } from "react-native";

import type { Mailbox } from "../mailboxes.ts";
import { useAgentsInstalled } from "../send-to-agent.ts";
import { Recipients, SenderField } from "./address-fields.tsx";
import { Attachments } from "./attachments.tsx";
import { useComposeActions } from "./use-compose-actions.ts";
import { useComposeDraft, type ComposeDraft } from "./use-compose-draft.ts";

export function Composer({
  initial,
  mailboxes,
  earlier,
}: {
  initial: ComposeDraft;
  mailboxes: Mailbox[];
  earlier?: ComposeDraft["reply"];
}) {
  const theme = useTheme();
  const agents = useAgentsInstalled();
  const [start] = useState(initial);
  const { editing, replying, forwarding } = start;
  const editor = useComposeDraft(start, mailboxes);
  const { from, fields, update, files, setFiles, dirty, draft, needsLegacyDraft } = editor;
  const { busy, canSend, picking, chooseSender, status, error, run, close } = useComposeActions(
    start,
    editor,
    earlier,
  );
  const bodyInput = useRef<ComponentRef<typeof TextInput>>(null);
  const positioned = useRef(false);
  const [focusBody] = useState(Boolean(fields.to));

  useEffect(() => {
    if (!focusBody) return;
    positioned.current = true;
    bodyInput.current?.setSelection(0, 0);
    bodyInput.current?.focus();
  }, [focusBody]);

  if (draft.identity.mailboxChanged)
    return (
      <EmptyState
        icon="square.and.pencil"
        title="The mailbox changed"
        description={error ?? "Reconnect the original mailbox to continue editing."}
        actions={<Button title="Keep on This iPhone" disabled={busy} onPress={() => run("keep")} />}
      />
    );

  const inputStyle = [typeStyle(theme, "lg"), { color: theme.colors.foreground }];
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={styles.content}
    >
      <Stack.Screen
        options={{
          title: editing ? "Draft" : replying ? "Reply" : forwarding ? "Forward" : "New message",
          gestureEnabled: !dirty && !busy,
          headerBackVisible: false,
          headerShadowVisible: false,
        }}
      />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button
          icon="xmark"
          accessibilityLabel="Close"
          disabled={busy}
          onPress={close}
        />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        {agents && (editing || draft.saveState === "saved") ? (
          <Stack.Toolbar.Button
            icon={agentMarkImage}
            iconRenderingMode="template"
            accessibilityLabel="Send to agent"
            disabled={busy || needsLegacyDraft}
            onPress={() => run("handoff")}
          />
        ) : null}
        <Stack.Toolbar.Button
          icon="arrow.up"
          accessibilityLabel="Send"
          tintColor={canSend ? theme.colors.foreground : theme.colors.faintForeground}
          disabled={!canSend}
          onPress={() => run("send")}
        />
      </Stack.Toolbar>
      <SenderField from={from} choose={chooseSender} disabled={busy} />
      <Recipients fields={fields} update={update} disabled={busy} />
      <TextInput
        accessibilityLabel={fields.subject ? "Subject" : undefined}
        placeholder="Subject"
        placeholderTextColor={theme.colors.mutedForeground}
        value={fields.subject}
        onChangeText={(subject) => update({ subject })}
        editable={!busy}
        multiline
        scrollEnabled={false}
        style={[
          typeStyle(theme, "2xl", "semibold"),
          { color: theme.colors.foreground, paddingTop: 12, paddingBottom: 10 },
        ]}
      />
      <TextInput
        ref={bodyInput}
        onFocus={() => {
          if (positioned.current) return;
          positioned.current = true;
          bodyInput.current?.setSelection(0, 0);
        }}
        accessibilityLabel={fields.body ? "Message" : undefined}
        placeholder="Message"
        placeholderTextColor={theme.colors.mutedForeground}
        value={fields.body}
        onChangeText={(body) => update({ body })}
        selectionColor={theme.colors.primary}
        editable={!busy}
        multiline
        scrollEnabled={false}
        style={[inputStyle, styles.body]}
      />
      <Attachments
        files={files}
        busy={busy}
        picking={picking}
        addFiles={run}
        remove={(file) => setFiles((current) => current.filter((entry) => entry !== file))}
      />
      {status && (
        <Text size="body" color="mutedForeground" accessibilityLiveRegion="polite">
          {status}
        </Text>
      )}
      {draft.remote?.kind === "unavailable" && (
        <Button
          title="Retry loading draft"
          variant="outline"
          disabled={busy}
          onPress={draft.takeTheirs}
        />
      )}
      {draft.remote?.kind === "conflict" && (
        <View style={{ gap: 8 }}>
          <Text size="sm">This draft was edited on another device.</Text>
          <View style={styles.footer}>
            <Button
              title="Use their version"
              size="sm"
              disabled={busy}
              onPress={draft.takeTheirs}
            />
            <Button title="Keep mine" size="sm" disabled={busy} onPress={draft.keepMine} />
          </View>
        </View>
      )}
      {draft.remote?.kind === "gone" && (
        <Button
          title="Save as a new draft"
          variant="outline"
          disabled={busy}
          onPress={draft.saveAsNew}
        />
      )}
      {error && (
        <Text color="error" size="sm" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingBottom: 38, gap: 8 },
  body: { minHeight: 220, lineHeight: 24, textAlignVertical: "top", padding: 0, marginTop: -11 },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 9 },
});
