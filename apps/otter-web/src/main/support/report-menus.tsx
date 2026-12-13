import {
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  TerminalIcon,
  UploadIcon,
} from "lucide-react";
import { features } from "../features";
import { Button, IconButton } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import type { ReportActions } from "./use-report-actions";
import type { ReportForm } from "./report";
import type { SupportDetails } from "./use-support-details";

export function ReportMenu({
  form,
  actions,
  details,
  onImport,
}: {
  form: ReportForm;
  actions: ReportActions;
  details: SupportDetails;
  onImport: () => void;
}) {
  const { agents, agentsLoading, terminals, loading } = details;
  const feedbackKind = form.report.kind;
  const session = form.review?.investigation?.session;
  const { busy, launch, save, leaveSession, chooseTerminal } = actions;
  const terminalName = terminals?.apps.find((item) => item.id === terminals.selectedId)?.name;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={!!busy || loading}
        render={
          <Button
            variant="primary"
            className="rounded-l-none border-l-primary-foreground/20 px-2"
            aria-label="Report actions"
          />
        }
      >
        <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top">
        {!session ? (
          <>
            <DropdownMenuLabel>
              {feedbackKind === "feature" ? "Refine with an agent" : "Investigate first"}
            </DropdownMenuLabel>
            {agents.map((item) => (
              <DropdownMenuItem
                key={item.id}
                icon={<TerminalIcon />}
                onClick={() => launch(item.id)}
              >
                Send to {item.label}
              </DropdownMenuItem>
            ))}
            {features.externalAgent && agents.length === 0 ? (
              <DropdownMenuLabel>
                {agentsLoading ? "Checking local agents…" : "No local Claude or Codex found"}
              </DropdownMenuLabel>
            ) : null}
            <DropdownMenuItem icon={<DownloadIcon />} onClick={save}>
              Download for another agent
            </DropdownMenuItem>
            <DropdownMenuLabel className="max-w-64 whitespace-normal font-normal">
              {features.externalAgent && agents.length > 0
                ? "Your report and files go to the agent’s AI provider. Its draft returns here for review."
                : "Open the download in your coding agent, then import its draft here."}
            </DropdownMenuLabel>
          </>
        ) : (
          <DropdownMenuItem onClick={() => leaveSession(true)}>New report</DropdownMenuItem>
        )}
        {terminals ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuSub label={"Terminal: " + (terminalName ?? "System default")}>
              <DropdownMenuCheckboxItem
                checked={!terminals.selectedId}
                onClick={() => chooseTerminal(null)}
              >
                System default{terminals.defaultName ? " (" + terminals.defaultName + ")" : ""}
              </DropdownMenuCheckboxItem>
              {terminals.apps.map((item) => (
                <DropdownMenuCheckboxItem
                  key={item.id}
                  checked={terminals.selectedId === item.id}
                  onClick={() => chooseTerminal(item.id)}
                >
                  {item.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSub>
          </>
        ) : null}
        {!form.review ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem icon={<UploadIcon />} onClick={onImport}>
              Import agent draft
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ReviewMenu({
  actions,
  session,
  onImport,
}: {
  actions: ReportActions;
  session: boolean;
  onImport: () => void;
}) {
  const { busy, copy, save, showFiles, leaveSession } = actions;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger disabled={!!busy} render={<IconButton label="More report options" />}>
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem icon={<CopyIcon />} onClick={copy}>
          Copy report
        </DropdownMenuItem>
        <DropdownMenuItem icon={<DownloadIcon />} onClick={save}>
          Download for an agent
        </DropdownMenuItem>
        <DropdownMenuItem icon={<UploadIcon />} onClick={onImport}>
          Import agent draft
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {session ? (
          <DropdownMenuItem onClick={showFiles}>Show report files</DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onClick={() => leaveSession(true)}>New report</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
