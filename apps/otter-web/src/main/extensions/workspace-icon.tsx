import { useEnabledAppModules } from "../modules/registry";

export function WorkspaceIcon({ id, className }: { id: string; className?: string }) {
  const Icon = useEnabledAppModules().find((module) => module.id === id)?.Icon;
  return Icon ? <Icon className={className} selected={false} /> : null;
}
