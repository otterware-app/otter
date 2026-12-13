import type { ShellNavigation, WorkspaceLocation } from "../extensions/types";
import type { AppModule } from "./types";

export function openModule(
  module: AppModule,
  previous: WorkspaceLocation | undefined,
  {
    resumeMail,
    resumeChats,
    openSpace,
  }: Pick<ShellNavigation, "resumeMail" | "resumeChats"> & {
    openSpace: (space: string, location: string, item: string | null) => void;
  },
) {
  const go = ({
    location = module.manifest.home,
    item = null,
  }: Partial<WorkspaceLocation> = {}) => {
    if (module.space) openSpace(module.space, location, item);
  };
  if (module.shell?.open) module.shell.open({ resumeMail, resumeChats, go });
  else go(previous);
}
