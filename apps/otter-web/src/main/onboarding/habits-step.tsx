import { useQuery, useMutation } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BellIcon,
  BellOffIcon,
  CheckIcon,
  InboxIcon,
  ListIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  getAdvanceDirection,
  setAdvanceDirection,
  type AdvanceDirection,
} from "@otter/extension-mail/client/advance-direction";
import type { NotificationsMode } from "@otter/extension-mail/client/api";
import { Button } from "@otter/ui/components/button";
import { SettingsGroup, SettingsRow } from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { toast } from "@otter/ui/components/toast";

import { appApi } from "../app-api";
import { features } from "../features";
import { osNames } from "../os-names";
import { useSetupPreferences } from "./setup-preferences";
import { StepHeader, SectionTitle, ChoiceCard } from "./step-controls";

const NOTIFY_CHOICES: {
  value: NotificationsMode;
  icon: ReactNode;
  title: string;
  description: string;
}[] = [
  {
    value: "inbox",
    icon: <InboxIcon />,
    title: "Inbox only",
    description: "New mail that lands in your inbox.",
  },
  {
    value: "all",
    icon: <BellIcon />,
    title: "All new mail",
    description: "Every label and folder, too.",
  },
  {
    value: "off",
    icon: <BellOffIcon />,
    title: "Off",
    description: "Check in when you're ready.",
  },
];

const ADVANCE_CHOICES: {
  value: AdvanceDirection;
  icon: ReactNode;
  title: string;
  description: string;
}[] = [
  {
    value: "next",
    icon: <ArrowDownIcon />,
    title: "The next one",
    description: "Work down the list.",
  },
  {
    value: "previous",
    icon: <ArrowUpIcon />,
    title: "The previous one",
    description: "Work up from the oldest.",
  },
  {
    value: "none",
    icon: <ListIcon />,
    title: "Back to the list",
    description: "Pick what's next yourself.",
  },
];

export function HabitsStep() {
  const { settings, update } = useSetupPreferences();
  const [advance, setAdvance] = useState<AdvanceDirection>(getAdvanceDirection);
  const onComputer = features.launchAtLogin || features.defaultMailApp;

  return (
    <>
      <StepHeader
        title="How you work"
        description="A few choices worth making now. Everything here lives in Settings → General later."
      />
      <SectionTitle>Tell me about new mail</SectionTitle>
      <div className="grid grid-cols-3 gap-3">
        {NOTIFY_CHOICES.map((c) => (
          <ChoiceCard
            key={c.value}
            icon={c.icon}
            title={c.title}
            description={c.description}
            selected={settings?.notificationsMode === c.value}
            onClick={() => void update({ notificationsMode: c.value })}
          />
        ))}
      </div>

      <div className="mt-8">
        <SectionTitle>After archiving or deleting, open</SectionTitle>
        <div className="grid grid-cols-3 gap-3">
          {ADVANCE_CHOICES.map((c) => (
            <ChoiceCard
              key={c.value}
              icon={c.icon}
              title={c.title}
              description={c.description}
              selected={advance === c.value}
              onClick={() => {
                setAdvance(c.value);
                setAdvanceDirection(c.value);
              }}
            />
          ))}
        </div>
      </div>

      {onComputer ? (
        <div className="mt-8">
          <SectionTitle>On this {osNames.computer}</SectionTitle>
          <SettingsGroup>
            {features.launchAtLogin ? (
              <SettingsRow
                title="Open at login"
                description="Mail is up to date before you look."
                control={
                  <Switch
                    checked={settings?.launchAtLogin ?? false}
                    disabled={!settings}
                    onCheckedChange={(checked) => void update({ launchAtLogin: checked })}
                  />
                }
              />
            ) : null}
            {features.defaultMailApp ? (
              <SettingsRow
                title="Default mail app"
                description={`Email links everywhere on your ${osNames.computer} open a new message here.`}
                control={<DefaultMailControl />}
              />
            ) : null}
          </SettingsGroup>
        </div>
      ) : null}
    </>
  );
}

function DefaultMailControl() {
  const status = useQuery({ queryKey: ["default-mail-app"], queryFn: appApi.getDefaultMailStatus });
  const setDefault = useMutation({ mutationFn: () => appApi.setDefaultMailApp() });
  if (status.data?.isDefault) {
    return (
      <span className="flex items-center gap-1.5 text-body text-muted-foreground">
        <CheckIcon className="size-3.5 text-success" />
        Otter
      </span>
    );
  }
  return (
    <Button
      size="sm"
      disabled={!status.data || setDefault.isPending}
      onClick={() =>
        setDefault.mutate(undefined, {
          onSettled: () => void status.refetch(),
          onError: (error) =>
            toast.error("Could not change your default mail app", { description: String(error) }),
        })
      }
    >
      Use Otter
    </Button>
  );
}
