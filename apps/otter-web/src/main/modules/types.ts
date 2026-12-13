import type { ExtensionManifest } from "@otter/contracts/extensions";
import type { ModuleManifest } from "@otter/contracts/modules";
import type { ShellContribution, WorkspaceContribution } from "../extensions/types";
import type { AppMode } from "../shell/spaces";

export type Workspace = WorkspaceContribution & ModuleManifest & { extensionId: string };

export type AppModule = {
  id: string;
  owner: ExtensionManifest;
  manifest: ModuleManifest;
  /** The saved rail order uses modes, including "agent" for the Agents module. */
  mode: AppMode;
  space?: string;
  Icon: WorkspaceContribution["Icon"];
  settingsPane?: string;
  Settings?: WorkspaceContribution["Settings"];
} & ({ shell: ShellContribution; workspace?: never } | { workspace: Workspace; shell?: never });
