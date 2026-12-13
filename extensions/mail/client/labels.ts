import { useCallback, useRef } from "react";
import {
  mutationOptions,
  useQuery,
  useQueries,
  useMutation,
  useMutationState,
  type QueryClient,
} from "@tanstack/react-query";
import { mailApi } from "./api.ts";
import { PENDING_LABEL_PREFIX } from "./label-tree.ts";
import { cachedPrincipal } from "./mailbox-cache.ts";
import type { MailLabel } from "./types.ts";
import { STALE_TIME, queryKeys } from "./query-keys.ts";

type Update = Parameters<typeof mailApi.updateLabel>[0];
type Edit =
  | { kind: "create"; label: MailLabel }
  | { kind: "update"; patch: Omit<Update, "accountId"> }
  | { kind: "delete"; labelId: string };

function applyEdit(labels: MailLabel[], edit: Edit) {
  if (edit.kind === "delete") return labels.filter((label) => label.id !== edit.labelId);
  if (edit.kind === "create") {
    const { label } = edit;
    return labels.some(
      (row) => row.id === label.id || (row.type === "user" && row.name === label.name),
    )
      ? labels
      : [...labels, label];
  }
  const { labelId, name, color } = edit.patch;
  const source = labels.find((label) => label.id === labelId);
  if (!source) return labels;
  return labels.map((label) => {
    if (label.id === labelId)
      return { ...label, ...(name ? { name } : {}), ...(color ? { color } : {}) };
    if (
      name &&
      label.type === "user" &&
      !labelId.startsWith("category:") &&
      !label.id.startsWith("category:") &&
      label.name.startsWith(source.name + "/")
    ) {
      return { ...label, name: name + label.name.slice(source.name.length) };
    }
    return label;
  });
}

function labelQuery(accountId: string, alias?: string) {
  return {
    queryKey: alias ? queryKeys.aliasLabels(accountId, alias) : queryKeys.labels(accountId),
    queryFn: () => mailApi.listLabels(accountId, alias),
    staleTime: STALE_TIME,
  };
}

type WriteResult = MailLabel | { ok: boolean };
type Entry = { edit: Edit; pending: boolean };
const mutationKey = ["mail:labelWrite"];

// A refresh or a read action can change the counts while a rename is pending.
// Keep edits in submission order over the live query, including later edits that finish first.
type Batch = { edits: Entry[]; refreshCounts: boolean; principal?: string };
const batches = new WeakMap<object, Batch>();

function beginLabelEdit(client: QueryClient, accountId: string, edit: Edit) {
  const cache = client.getQueryCache();
  const row = cache.build(client, labelQuery(accountId));
  const principal = cachedPrincipal(client, accountId);
  const previous = batches.get(row);
  const batch: Batch =
    previous && previous.principal === principal
      ? previous
      : { edits: [], refreshCounts: false, principal };
  const { edits } = batch;
  const entry = { edit, pending: true };
  edits.push(entry);
  if (edit.kind === "delete") batch.refreshCounts = true;
  batches.set(row, batch);

  const current = () =>
    Object.is(cache.get(row.queryHash), row) &&
    batches.get(row) === batch &&
    cachedPrincipal(client, accountId) === principal;
  const project = (labels: MailLabel[], entries: Entry[]) =>
    entries.reduce((rows, change) => applyEdit(rows, change.edit), labels);
  const settle = (result?: WriteResult) => {
    if (!current()) {
      if (batches.get(row) === batch) batches.delete(row);
      return;
    }
    if (!entry.pending) return;
    entry.pending = false;
    if (!result || ("ok" in result && !result.ok)) edits.splice(edits.indexOf(entry), 1);
    else if ("id" in result) entry.edit = { kind: "create", label: result };
    // Commit in order so a newer sync can supersede an accepted edit. On a cold
    // mailbox, keep the first load alive until we can commit or refresh the batch.
    const firstPending = edits.findIndex((change) => change.pending);
    if (firstPending !== -1 && row.state.data === undefined) return;
    const accepted = edits.splice(0, firstPending === -1 ? edits.length : firstPending);
    const queryKey = queryKeys.labels(accountId);
    if (accepted.length) {
      if (row.state.fetchStatus !== "idle") void client.cancelQueries({ queryKey, exact: true });
      client.setQueryData<MailLabel[]>(queryKey, (old) => old && project(old, accepted));
    }
    if (edits.length) return;
    batches.delete(row);
    void client.invalidateQueries({ queryKey });
    if (batch.refreshCounts) void client.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
  };
  return {
    accountId,
    current,
    select: (labels: MailLabel[]) => (current() ? project(labels, edits) : labels),
    settle,
  };
}

function useLabelQueries() {
  const pending = useMutationState({
    filters: { mutationKey, status: "pending", exact: true },
    select: (mutation) => mutation.state.context as ReturnType<typeof beginLabelEdit> | undefined,
  });
  return (accountId: string, alias?: string) => {
    return {
      ...labelQuery(accountId, alias),
      select:
        !alias && pending.length
          ? (labels: MailLabel[]) => {
              const batch = pending.find(
                (write) => write?.accountId === accountId && write.current(),
              );
              return batch ? batch.select(labels) : labels;
            }
          : undefined,
    };
  };
}

export function useLabels(accountId: string | null, alias?: string) {
  const labels = useLabelQueries();
  return useQuery({ ...labels(accountId ?? "", alias), enabled: accountId != null });
}

function labelWrite<Input extends { accountId: string }, Data extends WriteResult>(
  mutationFn: (input: Input) => Promise<Data>,
  change: (input: Input) => Edit,
) {
  return mutationOptions({
    mutationKey,
    mutationFn,
    onMutate: (input, { client }) => beginLabelEdit(client, input.accountId, change(input)),
    onSettled: (data, error, _input, batch) => batch?.settle(error ? undefined : data),
  });
}

export const labelWrites = {
  create: labelWrite(
    ({ accountId, name }: { accountId: string; name: string }) =>
      mailApi.createLabel(accountId, name),
    ({ name }) => ({
      kind: "create",
      label: { id: PENDING_LABEL_PREFIX + name, name, type: "user" },
    }),
  ),
  update: labelWrite(
    (input: Update) => mailApi.updateLabel(input),
    (patch) => ({ kind: "update", patch }),
  ),
  delete: labelWrite(
    ({ accountId, labelId }: { accountId: string; labelId: string }) =>
      mailApi.deleteLabel(accountId, labelId),
    ({ labelId }) => ({ kind: "delete", labelId }),
  ),
};

export function useCreateLabel() {
  return useMutation(labelWrites.create);
}

export function useUpdateLabel() {
  return useMutation(labelWrites.update);
}

export function useDeleteLabel() {
  return useMutation(labelWrites.delete);
}

export function useAllAccountLabels(
  accountIds: string[],
  enabled = true,
): { accountId: string; labels: MailLabel[]; isLoading: boolean }[] {
  const labels = useLabelQueries();
  const results = useQueries({
    queries: accountIds.map((id) => ({ ...labels(id), enabled })),
  });
  return accountIds.map((id, i) => ({
    accountId: id,
    labels: results[i]?.data ?? [],
    isLoading: results[i]?.isLoading ?? false,
  }));
}

export function useLabelResolver(
  accountIds: string[],
): (accountId: string | undefined, labelId: string) => MailLabel | undefined {
  const key = accountIds.join("\n");
  const combine = useCallback(
    (results: { data: MailLabel[] | undefined }[]) => {
      const ids = key.split("\n");
      const map = new Map<string, MailLabel>();
      results.forEach((r, i) => {
        for (const label of r.data ?? []) map.set(`${ids[i]}:${label.id}`, label);
      });
      return map;
    },
    [key],
  );
  const labels = useLabelQueries();
  const map = useQueries({
    queries: accountIds.map((id) => labels(id)),
    combine,
  });
  // A new function only when a label's name, type or color does: counts change with every
  // message read, and rows that take it (for their chips) can then skip re-rendering. It
  // reads the latest labels, counts included.
  const latest = useRef(map);
  // oxlint-disable-next-line react/refs -- the function below reads the latest labels when called.
  latest.current = map;
  const shape = [...map]
    .map(
      ([k, l]) => `${k}\t${l.name}\t${l.type}\t${l.color?.backgroundColor}\t${l.color?.textColor}`,
    )
    .join("\n");
  return useCallback(
    (accountId: string | undefined, labelId: string) =>
      accountId ? latest.current.get(`${accountId}:${labelId}`) : undefined,
    // oxlint-disable-next-line react/memo-dependencies -- `shape` is what decides a new function.
    [shape],
  );
}
