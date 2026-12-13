import type { Skill } from "../../client/api.ts";
import type { Citation } from "../../client/chat-cite.ts";
import { detachMail, useChatMail } from "../../client/chat-mail.ts";
import type { FollowUpBehavior } from "../../client/chat-queue.ts";
import {
  cancelQueuedEdit,
  sendMessage,
  setCitations,
  setDraft,
  updateQueued,
  useChats,
} from "../../client/chat-store.ts";
import {
  composeOutgoing,
  composerControls,
  composerHasContent,
  skillCommand,
  slashQuery,
  slashSkills,
  useSkills,
} from "../../client/composer.ts";
import { host } from "@otter/client/host";
import { Glass, GlassGroup } from "@otter/ui-native/components/glass";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { router } from "expo-router";
import { use, useEffect, useState, type ComponentRef, type RefObject } from "react";
import { Keyboard, Pressable, ScrollView, type TextInput, View } from "react-native";

import { useAskMorph } from "@otter/otter-agents-mobile/extension-kit/frame/ask-morph";
import { useScreenFocus } from "@otter/otter-agents-mobile/extension-kit/frame/use-screen-focus";
import { useChatAgent } from "./chat-agent.ts";
import { ComposerAction } from "./composer-action.tsx";
import { ComposerExtras } from "./composer-extras.tsx";
import { ComposerField } from "./composer-field.tsx";
import { COMPOSER_GAP, CONTROL_SIZE, ComposerPanelContext } from "./composer-panel.ts";
import { ComposerTray } from "./composer-tray.tsx";
import { useComposerFiles } from "./use-composer-files.ts";

const NO_CITATIONS: Citation[] = [];

export function Composer({
  chatId,
  input,
}: {
  chatId: string;
  input: RefObject<ComponentRef<typeof TextInput> | null>;
}) {
  const morph = useAskMorph((s) => (s.morph?.chatId === chatId ? s.morph : null));
  const agent = useChatAgent(chatId);
  const agentId = agent.id ?? "";
  const owner = useChats((s) => s.owner);
  const draft = useChats((s) => s.drafts[chatId] ?? "");
  const citations = useChats((s) => s.citations[chatId]) ?? NO_CITATIONS;
  const editing = useChats((s) => (s.editingQueued?.convoId === chatId ? s.editingQueued : null));
  const mail = useChatMail(chatId);
  const skills = useSkills(agentId, agent.usable).data ?? [];
  const [skill, setSkill] = useState<Skill | null>(null);
  const { open: panel, setOpen: setPanel } = use(ComposerPanelContext);
  const files = useComposerFiles();
  const focus = useScreenFocus();
  // Editing holds the queued message. Give it back when this composer leaves.
  useEffect(
    () => () => {
      if (owner === useChats.getState().owner) cancelQueuedEdit(chatId);
    },
    [chatId, owner],
  );

  const controls = composerControls(agent.provider, agent.traits);
  const choosesModel =
    agent.blank ||
    (!agent.traits?.subAgents &&
      (controls.pickModels || controls.traitOptions.length > 0 || controls.runtimeMode !== null));
  const hasContent =
    composerHasContent({ draft, skill, files: files.count, citations: citations.length }) ||
    mail !== null;
  const matching = skill ? [] : slashSkills(skills, slashQuery(draft));
  const type = (value: string) => {
    if (owner !== useChats.getState().owner) return;
    const command = skill ? null : skillCommand(value, skills);
    if (command) setSkill(command.skill);
    setDraft(chatId, command ? command.rest : value);
  };

  const send = (behavior: FollowUpBehavior) => {
    if (!focus.current || !hasContent) return;
    haptics.tap();
    if (editing) {
      const text = draft.trim();
      if (!text) return;
      updateQueued(editing.id, text);
      cancelQueuedEdit(chatId);
      return;
    }
    // A chat's turns load first: sending before would start it over.
    if (!agent.usable || !agent.convo?.loaded) return;
    const taken = files.take();
    if (!taken) {
      host().notice({ tone: "info", title: "Attachments are still being added" });
      return;
    }
    const { staged, sent } = taken;
    const msg = composeOutgoing({
      convoId: chatId,
      agentId,
      draft,
      skill,
      citations,
      staged,
      sent,
      attached: mail,
      mailReader: agent.traits?.mailReader,
    });
    setDraft(chatId, "");
    setSkill(null);
    setCitations(chatId, () => []);
    detachMail(chatId);
    setPanel(false);
    Keyboard.dismiss();
    sendMessage(msg, behavior);
  };

  const togglePanel = () => {
    haptics.tap();
    // The keyboard comes up over the panel; the panel leaves once it's there.
    if (panel) return input.current?.focus();
    setPanel(true);
  };

  const showModels = () => {
    setPanel(false);
    Keyboard.dismiss();
    router.push({ pathname: "/agents/[id]/model", params: { id: chatId } });
  };
  const model = choosesModel ? showModels : undefined;
  const clearSkill = () => setSkill(null);
  const showSkills = () => {
    setDraft(chatId, "/");
    input.current?.focus();
  };
  return (
    <View style={{ paddingHorizontal: 10, paddingTop: 6, paddingBottom: 6, gap: COMPOSER_GAP }}>
      {matching.length > 0 ? (
        <SkillMenu
          skills={matching}
          onPick={(picked) => {
            setSkill(picked);
            setDraft(chatId, "");
          }}
        />
      ) : null}
      <ComposerExtras
        chatId={chatId}
        agentName={agent.label}
        attachments={{ editing: Boolean(editing), citations, files, mail, skill }}
        clearSkill={clearSkill}
      />
      <GlassGroup spacing={8} style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
        {morph ? (
          <View style={{ width: CONTROL_SIZE, height: CONTROL_SIZE }} />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={panel ? "Show keyboard" : "Attach and more"}
            onPress={togglePanel}
          >
            <Glass
              shape="circle"
              interactive
              style={{
                width: CONTROL_SIZE,
                height: CONTROL_SIZE,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon name={panel ? "keyboard" : "plus"} size={panel ? 17 : 20} />
            </Glass>
          </Pressable>
        )}
        <ComposerField
          input={input}
          agent={agent}
          morph={morph}
          draft={draft}
          onChange={type}
          onClearSkill={skill ? clearSkill : undefined}
          onModel={model}
          paste={files.paste}
        />
        {morph ? (
          <View style={{ width: CONTROL_SIZE, height: CONTROL_SIZE }} />
        ) : (
          <ComposerAction
            chatId={chatId}
            agent={agent}
            hasContent={hasContent}
            editing={Boolean(editing)}
            withFiles={files.count > 0}
            onSend={send}
          />
        )}
      </GlassGroup>
      {panel ? (
        <ComposerTray
          agent={agent}
          files={files}
          onSkills={skills.length > 0 && draft === "" ? showSkills : undefined}
          onModel={model}
        />
      ) : null}
    </View>
  );
}

function SkillMenu({ skills, onPick }: { skills: Skill[]; onPick: (skill: Skill) => void }) {
  return (
    <Glass shape={{ radius: 16 }}>
      <Text
        size="2xs"
        weight="bold"
        color="mutedForeground"
        style={{ letterSpacing: 0.8, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4 }}
      >
        SKILLS
      </Text>
      <ScrollView style={{ maxHeight: 180 }} keyboardShouldPersistTaps="always">
        {skills.map((s) => (
          <Pressable
            key={s.name}
            accessibilityRole="button"
            onPress={() => onPick(s)}
            style={{ paddingHorizontal: 14, paddingVertical: 9, gap: 1 }}
          >
            <Text size="base" weight="medium">
              /{s.name}
            </Text>
            {s.description ? (
              <Text size="body" color="mutedForeground" numberOfLines={1}>
                {s.description}
              </Text>
            ) : null}
          </Pressable>
        ))}
      </ScrollView>
    </Glass>
  );
}
