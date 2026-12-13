import { useQuery, useMutation, useQueryClient, queryOptions } from "@tanstack/react-query";
import { mailApi } from "./api.ts";
import { refreshAfterChange } from "./optimistic-changes.ts";
import { type ContactSuggestion } from "./types.ts";
import { STALE_TIME } from "./query-keys.ts";
import { useMailSearchProfile } from "./search-profile.ts";

export function useSendMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: mailApi.sendMessage,
    onSuccess: (_data, params) => refreshAfterChange(qc, params.accountId),
  });
}

export function contactsQuery(q: string, scopeKey?: string) {
  const active = !!scopeKey && q.trim().length > 0;
  return queryOptions<ContactSuggestion[]>({
    queryKey: ["gmail:suggestContacts", active ? q : null, scopeKey],
    queryFn: () => mailApi.suggestContacts({ q }),
    enabled: active,
    staleTime: STALE_TIME,
  });
}

export function useSuggestContacts(q: string, enabled = true) {
  const profile = useMailSearchProfile();
  return useQuery(contactsQuery(q, enabled ? profile?.scopeKey : undefined));
}

export function useGetAttachment() {
  return useMutation({
    mutationFn: (params: {
      accountId: string;
      messageId: string;
      attachmentId: string;
      filename: string;
      mimeType: string;
    }) => {
      return mailApi.getAttachment(params);
    },
  });
}
