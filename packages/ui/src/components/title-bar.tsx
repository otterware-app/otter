import type { ReactNode } from "react";

export function TitleBar({
  leading,
  trailing,
  children,
}: {
  leading: ReactNode;
  trailing: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="title-bar"
      data-toolbar=""
      className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-workspace px-4"
    >
      {leading}
      {children}
      {trailing}
    </div>
  );
}
