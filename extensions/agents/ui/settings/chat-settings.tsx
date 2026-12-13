import {
  AGENT_NOTIFICATIONS_OPTIONS,
  FOLLOW_UP_BEHAVIORS,
  agentNotificationsDescription,
  autoSettleDaysOf,
  useAgentNotificationsMode,
} from "../../client/agent-settings";
import type { AgentNotificationsMode } from "../../client/api";
import {
  AUTO_SETTLE_DEFAULT_DAYS,
  AUTO_SETTLE_MAX_DAYS,
  setAutoSettleDays,
  useAutoSettleDays,
} from "../../client/auto-settle";
import { setFollowUpBehavior, useFollowUpBehavior } from "../../client/chat-queue";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import {
  SettingsResetButton,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { useState, type ReactNode } from "react";
import { shortcutText } from "@otter/otter-web/extension-kit/keybindings/keys";
import { osNames } from "@otter/otter-web/extension-kit/os-names";
import { searchableSetting } from "@otter/otter-web/extension-kit/settings/settings-catalog";

function AgentNotificationsRow() {
  const { mode, update } = useAgentNotificationsMode();
  return (
    <SettingsRow
      {...searchableSetting("agent-notifications")}
      resetAction={
        mode !== null && mode !== "all" ? (
          <SettingsResetButton label="agent notifications" onClick={() => update("all")} />
        ) : null
      }
      description={agentNotificationsDescription(mode, osNames.computer)}
      control={
        <SettingsSelect
          value={mode ?? undefined}
          onValueChange={(value) => update(value as AgentNotificationsMode)}
          options={AGENT_NOTIFICATIONS_OPTIONS}
          ariaLabel="Agent notifications"
        />
      }
    />
  );
}

export function ChatSection({ children }: { children: ReactNode }) {
  const behavior = useFollowUpBehavior();
  return (
    <SettingsSection title="Chat">
      {children}
      <AgentNotificationsRow />
      <SettingsRow
        {...searchableSetting("follow-up-behavior")}
        resetAction={
          behavior !== "queue" ? (
            <SettingsResetButton
              label="follow-up behavior"
              onClick={() => setFollowUpBehavior("queue")}
            />
          ) : null
        }
        description={`Queue follow-ups while the agent runs or steer the current run. Press ${shortcutText("mod+enter")} to do the opposite for one message.`}
        control={
          <Select
            items={FOLLOW_UP_BEHAVIORS}
            value={behavior}
            onValueChange={(value) => {
              if (value) setFollowUpBehavior(value);
            }}
          >
            <SelectTrigger variant="pill" aria-label="Follow-up behavior">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FOLLOW_UP_BEHAVIORS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SettingsSection>
  );
}

export function AutoSettleSection() {
  const days = useAutoSettleDays();
  return (
    <SettingsSection title="Auto-settle">
      <SettingsRow
        {...searchableSetting("auto-settle")}
        description="Chats with no new messages for a while settle on their own."
        resetAction={
          days !== AUTO_SETTLE_DEFAULT_DAYS ? (
            <SettingsResetButton
              label="auto-settle"
              onClick={() => setAutoSettleDays(AUTO_SETTLE_DEFAULT_DAYS)}
            />
          ) : null
        }
        control={
          <Switch
            checked={days !== null}
            onCheckedChange={(on: boolean) =>
              setAutoSettleDays(on ? AUTO_SETTLE_DEFAULT_DAYS : null)
            }
            aria-label="Auto-settle inactive chats"
          />
        }
      />
      {days !== null ? (
        <SettingsRow
          title="Days before auto-settle"
          description="Any new message brings a chat back."
          control={<AutoSettleDaysInput days={days} />}
        />
      ) : null}
    </SettingsSection>
  );
}

/** Shows the saved days again once you're done: what you typed, clamped, or nothing kept. */
function AutoSettleDaysInput({ days }: { days: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const next = draft === null ? null : autoSettleDaysOf(draft);
    if (next !== null) setAutoSettleDays(next);
    setDraft(null);
  };
  return (
    <Input
      type="number"
      min={1}
      max={AUTO_SETTLE_MAX_DAYS}
      value={draft ?? String(days)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
      aria-label="Days of inactivity before auto-settle"
      className="w-20"
    />
  );
}
