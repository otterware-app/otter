import { browserCall } from "./bridge";
import { useState } from "react";

import { Dialog } from "@otter/ui/components/dialog";
import { Text } from "@otter/ui/components/text";
import { toast } from "@otter/ui/components/toast";
import { searchableSetting } from "@otter/otter-web/extension-kit/settings/settings-catalog";
import { osNames } from "@otter/otter-web/extension-kit/os-names";
import { modKeyName } from "@otter/otter-web/extension-kit/keybindings/keys";
import { ExtensionsSection } from "./extensions-section";
import { ImportSection } from "./import-section";
import { setOpenLinksIn, useBrowser, type OpenLinksIn } from "./store";
import { Button } from "@otter/ui/components/button";
import { Switch } from "@otter/ui/components/switch";
import { getSyncedPreference, setSyncedPreference } from "@otter/client/preferences";
import {
  SettingsSelect,
  SettingsResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "@otter/ui/components/settings";

const OPEN_LINKS_OPTIONS: { value: OpenLinksIn; label: string }[] = [
  { value: "app", label: "In Otter" },
  { value: "browser", label: "In your default browser" },
];

export function BrowserSettingsPane() {
  const openLinksIn = useBrowser((s) => s.openLinksIn);
  const [clearing, setClearing] = useState(false);
  const [solveCaptchas, setSolveCaptchas] = useState(
    () => getSyncedPreference("browser:solve-captchas") !== "false",
  );

  return (
    <SettingsPageContainer title="Browser">
      <SettingsSection title="Links">
        <SettingsRow
          {...searchableSetting("browser-links")}
          resetAction={
            openLinksIn !== "app" ? (
              <SettingsResetButton label="open links" onClick={() => setOpenLinksIn("app")} />
            ) : null
          }
          description={`Links in mail and chat open in a tab in the browser panel, or in your ${osNames.computer}'s default browser. ${modKeyName}-click opens one the other way.`}
          control={
            <SettingsSelect
              value={openLinksIn}
              onValueChange={(value) => setOpenLinksIn(value as OpenLinksIn)}
              options={OPEN_LINKS_OPTIONS}
              ariaLabel="Open links"
            />
          }
        />
      </SettingsSection>

      <SettingsSection title="Agents">
        <SettingsRow
          {...searchableSetting("browser-solve-captchas")}
          description="Your agents solve the CAPTCHAs they meet on websites during your tasks, without asking you each time."
          control={
            <Switch
              checked={solveCaptchas}
              onCheckedChange={(on) => {
                setSolveCaptchas(on);
                setSyncedPreference("browser:solve-captchas", on ? "true" : "false");
              }}
            />
          }
        />
      </SettingsSection>

      <ExtensionsSection />

      <ImportSection />

      <SettingsSection title="Browsing data">
        <SettingsRow
          {...searchableSetting("browser-data")}
          description="Signs you out of every site and clears cookies, site data and the cache. Chrome extensions stay installed."
          control={
            <Button size="sm" onClick={() => setClearing(true)}>
              Clear…
            </Button>
          }
        />
      </SettingsSection>

      <Dialog
        open={clearing}
        onOpenChange={setClearing}
        title="Clear browsing data?"
        confirmLabel="Clear"
        confirmVariant="destructive"
        onConfirm={async () => {
          try {
            await browserCall("browser:clearData");
            setClearing(false);
            toast.success("Browsing data cleared");
          } catch (error) {
            toast.error(`Couldn't clear browsing data: ${error}`);
          }
        }}
      >
        <Text variant="small">
          You'll be signed out of the sites you use in Otter's browser. Your mail isn't affected.
        </Text>
      </Dialog>
    </SettingsPageContainer>
  );
}
