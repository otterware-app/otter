import { LockIcon, LockOpenIcon, PenLineIcon } from "lucide-react";
import { RUNTIME_MODES } from "../../client/model-picker.ts";
import { type RuntimeMode } from "../../client/api.ts";

export const RUNTIME_MODE_ICONS: Record<RuntimeMode, typeof LockIcon> = {
  "approval-required": LockIcon,
  "auto-accept-edits": PenLineIcon,
  "full-access": LockOpenIcon,
};

export const RUNTIME_MODE_OPTIONS = RUNTIME_MODES.map((mode) => ({
  ...mode,
  icon: RUNTIME_MODE_ICONS[mode.value],
}));
