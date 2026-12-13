import { useEffect, useState } from "react";
import { useQueries, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { PaletteResult, PaletteSearch } from "../../extensions/types";
import type { PaletteGroup } from "./groups";

type Provider = PaletteSearch & { id: string };

export function extensionQuery(provider: Provider, text: string, scope: string) {
  return {
    queryKey: ["palette-search", provider.id, text, scope] as const,
    queryFn: () => provider.search(text),
    networkMode: provider.local ? ("always" as const) : ("online" as const),
    staleTime: 30_000,
    retry: false,
  };
}

// A connection change removes its queries, including mounted rows whose actions
// captured the old connection. Wait for fresh input before searching the new one.
export function onSearchRemoved(
  client: QueryClient,
  text: string,
  scope: string,
  removed: (id: string) => void,
) {
  return client.getQueryCache().subscribe((event) => {
    if (event.type !== "removed") return;
    const [kind, id, query, profile] = event.query.queryKey;
    if (kind === "palette-search" && typeof id === "string" && query === text && profile === scope)
      removed(id);
  });
}

export function extensionGroup(
  client: QueryClient,
  label: string,
  key: ReturnType<typeof extensionQuery>["queryKey"],
  data: PaletteResult[] | undefined,
): PaletteGroup[] {
  const current = () => client.getQueryData(key) === data;
  if (!data?.length || !current()) return [];
  return [
    {
      id: `extension:${key[1]}`,
      label,
      items: data.slice(0, 8).map(({ id, title, description, keywords, Icon, run }) => ({
        id,
        title,
        description,
        keywords,
        icon: <Icon className="size-4" />,
        run: () => {
          if (current()) run();
        },
      })),
    },
  ];
}

export function useExtensionResults(
  providers: Provider[],
  text: string,
  scope: string | undefined,
) {
  const client = useQueryClient();
  const [blocked, setBlocked] = useState<{ text: string; ids: Set<string> }>();
  if (blocked && blocked.text !== text) setBlocked(undefined);
  useEffect(() => {
    if (!text || !scope) return;
    return onSearchRemoved(client, text, scope, (id) => {
      setBlocked((previous) => ({
        text,
        ids: new Set(previous?.text === text ? previous.ids : []).add(id),
      }));
    });
  }, [client, text, scope]);
  const active = providers.filter((provider) => !blocked?.ids.has(provider.id));
  const queries =
    scope && text ? active.map((provider) => extensionQuery(provider, text, scope)) : [];
  const matches = useQueries({ queries });
  return {
    groups: queries.flatMap(({ queryKey }, index) =>
      extensionGroup(client, active[index]!.label, queryKey, matches[index]?.data),
    ),
    searching: matches.some((result) => result.isLoading),
  };
}
