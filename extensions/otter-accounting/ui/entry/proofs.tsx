import { MAX_PROOF_BYTES } from "@otter/contracts/accounting";
import { Button, IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { toast } from "@otter/ui/components/toast";
import { ChevronDownIcon, PaperclipIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { captureAccountingSession, useProofs } from "../../shared/hooks";
import { accountingApi, type EntryDetail, type LayerPatch, type Workspace } from "../../shared/api";
import { useAccountingAction, useChange } from "../actions";
import { Section } from "./fields";

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** An entry's proof: its files, the way to add one, and what's said when there is none. */
export function ProofSection({
  workspace,
  entry,
  writable,
}: {
  workspace: Workspace;
  entry: EntryDetail;
  writable: boolean;
}) {
  const change = useChange(workspace.id);
  const client = useQueryClient();
  const perform = useAccountingAction();
  const input = useRef<HTMLInputElement>(null);
  const all = useProofs(workspace.id).data ?? [];
  const mine = entry.proofIds.flatMap((id) => all.filter((p) => p.id === id));
  const waiting = all.filter((p) => p.entries === 0);
  const set = (patch: LayerPatch, done: string) =>
    void change(() => accountingApi.annotate(workspace.id, [entry.id], patch), done);
  const reading = useRef<FileReader | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(
    () => () => {
      reading.current?.abort();
      reading.current = null;
    },
    [],
  );
  const add = (file?: File) => {
    if (!file || reading.current) return;
    if (file.size > MAX_PROOF_BYTES) return void toast.error(`${file.name} is over 25 MB.`);
    const session = captureAccountingSession(client);
    const reader = new FileReader();
    reading.current = reader;
    setPending(true);
    const finish = () => {
      if (reading.current !== reader) return;
      reading.current = null;
      setPending(false);
    };
    reader.addEventListener("load", () => {
      if (reading.current !== reader || !session()) return finish();
      const base64 = String(reader.result).replace(/^data:[^,]*,/, "");
      void change(
        () =>
          accountingApi.addProof(
            workspace.id,
            { name: file.name, type: file.type, base64 },
            entry.id,
          ),
        `Attached ${file.name}`,
      ).finally(finish);
    });
    reader.addEventListener("error", () => {
      if (session() && reading.current === reader) toast.error(`Couldn't read ${file.name}.`);
      finish();
    });
    reader.readAsDataURL(file);
  };
  return (
    <Section title="Proof">
      {mine.map((proof) => (
        <div key={proof.id} className="flex items-center gap-1.5">
          <Button
            size="sm"
            className="min-w-0 flex-1 justify-start"
            onClick={() =>
              void perform(() => accountingApi.openProof(workspace.id, proof.id, proof.name))
            }
          >
            <PaperclipIcon />
            <span className="truncate">{proof.name}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {size(proof.size)}
            </span>
          </Button>
          {writable ? (
            <HintTooltip label="Detach">
              <IconButton
                label="Detach"
                onClick={() =>
                  set(
                    { proofIds: entry.proofIds.filter((id) => id !== proof.id) },
                    `Detached ${proof.name}`,
                  )
                }
              >
                <XIcon />
              </IconButton>
            </HintTooltip>
          ) : null}
        </div>
      ))}
      {mine.length === 0 && entry.proofMark ? (
        <span className="text-body text-muted-foreground">
          {entry.proofMark === "missing" ? "Its proof is still missing." : "It needs no proof."}
        </span>
      ) : null}
      {writable ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={input}
            type="file"
            className="hidden"
            onChange={(e) => {
              add(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <Button size="xs" disabled={pending} onClick={() => input.current?.click()}>
            <PlusIcon />
            Add a file
          </Button>
          {waiting.length ? (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
                Waiting receipts
                <ChevronDownIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-64">
                {waiting.slice(0, 20).map((proof) => (
                  <DropdownMenuItem
                    key={proof.id}
                    icon={<PaperclipIcon />}
                    onClick={() =>
                      set({ proofIds: [...entry.proofIds, proof.id] }, `Attached ${proof.name}`)
                    }
                  >
                    {proof.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {mine.length === 0 ? (
            <>
              <Button
                size="xs"
                variant="ghost-muted"
                aria-pressed={entry.proofMark === "missing"}
                onClick={() =>
                  set(
                    { proofMark: entry.proofMark === "missing" ? null : "missing" },
                    entry.proofMark === "missing"
                      ? "No longer marked missing"
                      : "Marked as missing proof",
                  )
                }
              >
                {entry.proofMark === "missing" ? "Not missing" : "Still missing"}
              </Button>
              <Button
                size="xs"
                variant="ghost-muted"
                aria-pressed={entry.proofMark === "not_required"}
                onClick={() =>
                  set(
                    { proofMark: entry.proofMark === "not_required" ? null : "not_required" },
                    entry.proofMark === "not_required"
                      ? "Proof may be needed again"
                      : "Marked as needing no proof",
                  )
                }
              >
                {entry.proofMark === "not_required" ? "May need proof" : "None needed"}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </Section>
  );
}
