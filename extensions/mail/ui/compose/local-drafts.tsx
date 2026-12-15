import { useEffect, useRef, useState } from "react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@otter/ui/components/button";
import { toast } from "@otter/ui/components/toast";
import { mailApi, type SaveDraftParams } from "../../client/api.ts";
import { useMailIdentity, mailIdentity } from "../../client/identity.ts";
import { cachedPrincipal, principalFor } from "../../client/mailbox-cache.ts";
import { invalidateMailCaches, queryKeys } from "../../client/query-keys.ts";
import type { MailAccount } from "../../client/types.ts";
import { openSavedDraft } from "./undo-send";

type Copy = { id: string; scope: string; request: SaveDraftParams; date: number };
const copiesKey = ["mail:local-drafts"];
const editingKey = ["mail:editing-local-drafts"];
function useEditing() {
  return useQuery<string[]>({
    queryKey: editingKey,
    queryFn: skipToken,
    initialData: [],
    gcTime: 0,
  }).data;
}
async function store<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("otter-mail-recovery", 1);
    open.addEventListener("upgradeneeded", () =>
      open.result.createObjectStore("copies", { keyPath: "id" }).createIndex("scope", "scope"),
    );
    open.addEventListener("error", () => reject(open.error));
    open.addEventListener("success", () => resolve(open.result));
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("copies", mode);
      const request = run(tx.objectStore("copies"));
      tx.addEventListener("complete", () => resolve(request.result));
      tx.addEventListener("abort", () => reject(tx.error));
    });
  } finally {
    db.close();
  }
}

export function useLocalDraft() {
  const client = useQueryClient();
  const identity = useMailIdentity();
  const [id] = useState(() => crypto.randomUUID());
  const exists = useRef(false);
  useEditing();
  const invalidate = () => void client.invalidateQueries({ queryKey: copiesKey });
  useEffect(() => {
    client.setQueryData<string[]>(editingKey, (prev) => [...(prev ?? []), id]);
    return () => {
      client.setQueryData<string[]>(editingKey, (prev) => prev?.filter((key) => key !== id));
      if (exists.current) void client.invalidateQueries({ queryKey: copiesKey });
    };
  }, [client, id]);
  return {
    async write(request: SaveDraftParams) {
      if (!identity || identity !== mailIdentity.read() || !globalThis.indexedDB) return false;
      const copy: Copy = { id, scope: JSON.stringify(identity), date: Date.now(), request };
      await store("readwrite", (s) => s.put(copy));
      exists.current = true;
      invalidate();
      return true;
    },
    clear() {
      if (!exists.current) return;
      exists.current = false;
      void store("readwrite", (s) => s.delete(id)).then(invalidate, () =>
        toast.error("Couldn’t remove the old local copy."),
      );
    },
  };
}

export function LocalDrafts({
  accounts,
  accountIds,
  alias,
  filter,
}: {
  accounts: MailAccount[];
  accountIds: string[];
  alias?: string;
  filter: string;
}) {
  const owner = useMailIdentity();
  const client = useQueryClient();
  const scope = JSON.stringify(owner);
  const copies = useQuery<Copy[]>({
    queryKey: [...copiesKey, scope],
    queryFn: () => store("readonly", (s) => s.index("scope").getAll(scope)),
    enabled: !!owner && !!globalThis.indexedDB,
    retry: false,
    gcTime: 0,
  });
  const [busy, setBusy] = useState(false);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const editing = useEditing() ?? [];
  const visible = copies.data
    ?.filter(
      ({ id, request: r }) =>
        !editing.includes(id) &&
        accountIds.includes(r.accountId) &&
        accounts.some((a) => a.id === r.accountId) &&
        principalFor(accounts, r.accountId) === r.principal &&
        (!alias || alias.toLowerCase() === r.from?.toLowerCase()) &&
        [r.to, r.cc, r.subject, r.body].join(" ").toLowerCase().includes(filter.toLowerCase()),
    )
    .sort((a, b) => b.date - a.date);
  const retry = async ({ id, request }: Copy, asNew: boolean) => {
    const current = () =>
      owner === mailIdentity.read() &&
      client
        .getQueryData<MailAccount[]>(queryKeys.accounts())
        ?.some((a) => a.id === request.accountId) &&
      cachedPrincipal(client, request.accountId) === request.principal;
    if (!current() || busy) return;
    setBusy(true);
    try {
      const saved = await mailApi.saveDraft(
        asNew
          ? {
              ...request,
              sessionKey: id,
              draftId: undefined,
              expectRevision: undefined,
              expectMessageId: undefined,
            }
          : request,
      );
      if (!current()) return;
      if ("gone" in saved || "conflict" in saved) {
        setConflicts((prev) => [...prev, id]);
        return;
      }
      await store("readwrite", (s) => s.delete(id));
      void copies.refetch();
      if (!current()) return;
      invalidateMailCaches(client);
      if (saved.messageId)
        openSavedDraft({ accountId: request.accountId, messageId: saved.messageId });
    } catch {
      if (current()) toast.error("Couldn’t sync. Your draft is still saved on this device.");
    } finally {
      setBusy(false);
    }
  };
  if (!visible?.length) return null;
  return (
    <div className="flex max-h-[35%] shrink-0 flex-col gap-workspace overflow-y-auto border-b border-border/50 p-(--workspace-gap)">
      {visible.map((copy) => {
        const conflict = conflicts.includes(copy.id);
        return (
          <div key={copy.id} className="flex shrink-0 items-center gap-workspace">
            <div className="min-w-0 flex-1 text-sm">
              <p className="truncate font-medium">
                {copy.request.subject || copy.request.to || "(no subject)"}
              </p>
              <p className="truncate">{copy.request.body}</p>
              <span className="text-xs text-warning-foreground">
                {conflict ? "Original changed or was removed" : "Saved on this device · Not synced"}
              </span>
            </div>
            <Button size="sm" disabled={busy} onClick={() => void retry(copy, conflict)}>
              {conflict ? "Save as new" : "Retry"}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
