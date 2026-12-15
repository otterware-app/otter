import { useNavigate } from "@tanstack/react-router";
import { resetLab, setLab, useLab, useLabOverridden, useVisibleLabs } from "@otter/client/flags";
import type { FlagDefinition, LabFlag } from "@otter/contracts/flags";
import {
  SettingsGroup,
  SettingsPageContainer,
  SettingsResetButton,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";

import type { SettingsPane } from "../app-api";
import { useNavigationStyle } from "../theme/interface-settings";
import { labApplies } from "./settings-search";
import { labSearchAnchorId, searchableSetting } from "./settings-catalog";

export function LabsPane() {
  const navigation = useNavigationStyle();
  const visibleLabs = useVisibleLabs().filter((flag) => labApplies(flag, navigation));
  const betaFlags = visibleLabs.filter((flag) => flag.stage === "beta");
  const alphaFlags = visibleLabs.filter((flag) => flag.stage === "alpha");

  return (
    <SettingsPageContainer
      title="Labs"
      description="Experimental features and temporary settings you can try early. Things here may change or go away."
    >
      {visibleLabs.length === 0 ? (
        <SettingsGroup>
          <SettingsRow title="No experimental features on this channel right now." />
        </SettingsGroup>
      ) : (
        <>
          {betaFlags.length > 0 ? (
            <SettingsSection title="Beta">
              {betaFlags.map((flag) => (
                <LabFlagRow key={flag.id} flag={flag} />
              ))}
            </SettingsSection>
          ) : null}
          {alphaFlags.length > 0 ? (
            <SettingsSection title="Alpha">
              {alphaFlags.map((flag) => (
                <LabFlagRow key={flag.id} flag={flag} />
              ))}
            </SettingsSection>
          ) : null}
        </>
      )}
    </SettingsPageContainer>
  );
}

function LabFlagRow({ flag }: { flag: LabFlag }) {
  const navigate = useNavigate();
  const value = useLab(flag.id);
  const overridden = useLabOverridden(flag.id);
  const { link } = flag as FlagDefinition;

  return (
    <SettingsRow
      {...searchableSetting(labSearchAnchorId(flag.id))}
      title={flag.title}
      description={
        link ? (
          <>
            {flag.description}{" "}
            <button
              type="button"
              onClick={() =>
                void navigate({
                  to: "/settings/$pane",
                  params: { pane: link.pane as SettingsPane },
                })
              }
              className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
            >
              {link.label}
            </button>
          </>
        ) : (
          flag.description
        )
      }
      resetAction={
        overridden ? (
          <SettingsResetButton label={flag.title.toLowerCase()} onClick={() => resetLab(flag.id)} />
        ) : null
      }
      control={
        flag.kind === "boolean" ? (
          <Switch
            checked={value === true}
            onCheckedChange={(checked) => setLab(flag.id, checked as never)}
            aria-label={flag.title}
          />
        ) : (
          <SettingsSelect
            value={String(value)}
            onValueChange={(next) => setLab(flag.id, next as never)}
            options={flag.options.map((option) => ({ value: option.value, label: option.label }))}
            ariaLabel={flag.title}
          />
        )
      }
    />
  );
}
