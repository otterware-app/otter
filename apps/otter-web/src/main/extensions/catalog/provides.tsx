import { useState, type ReactNode } from "react";
import { groups, type Capability, type Declarations } from "./library";
import { Badge } from "@otter/ui/components/badge";
import { Button } from "@otter/ui/components/button";
import { SettingsRow, SettingsSection } from "@otter/ui/components/settings";

export type { Capability, Declarations } from "./library";
type Status = "Available" | "Access off" | "Unavailable" | "Off" | "Needs a connection" | "Hidden";

function ContributionNames({ names }: { names: string[] }) {
  const [expanded, setExpanded] = useState(false);
  if (names.length <= 4) return names.join(" · ");
  return (
    <>
      {(expanded ? names : names.slice(0, 3)).join(" · ")}{" "}
      <Button
        variant="link"
        size="xs"
        aria-expanded={expanded}
        className="h-auto border-0 p-0 text-body font-medium"
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? "Show less" : `Show ${names.length - 3} more`}
      </Button>
    </>
  );
}

export function Provides({
  contributes,
  status,
  description,
  action,
}: {
  contributes: Declarations;
  status: (kind: Capability, id: string) => Status | undefined;
  description?: string;
  action?: ReactNode;
}) {
  const rows = new Map<string, { title: string; state: Status | undefined; names: Set<string> }>();
  for (const [kind, title] of groups) {
    for (const item of contributes[kind] ?? []) {
      const state = status(kind, item.id);
      const key = title + "-" + state;
      const row = rows.get(key) ?? { title, state, names: new Set<string>() };
      row.names.add(item.title);
      rows.set(key, row);
    }
  }
  return (
    <SettingsSection title="What it adds" description={description} headerAction={action}>
      {Array.from(rows, ([key, { title, names, state }]) => (
        <SettingsRow
          key={key}
          title={title}
          description={<ContributionNames names={[...names]} />}
          control={
            state ? (
              <Badge variant={state === "Available" ? "secondary" : "outline"}>{state}</Badge>
            ) : undefined
          }
        />
      ))}
    </SettingsSection>
  );
}
