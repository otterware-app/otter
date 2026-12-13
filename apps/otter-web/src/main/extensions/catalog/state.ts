import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { catalog, type useCatalog } from "@otter/client/catalog";
import { readableError } from "@otter/client/errors";
import type { CatalogChange, CatalogInvocation, CatalogRequest } from "@otterware/sdk/host";
import { toast } from "@otter/ui/components/toast";

export const CatalogContext = createContext<ReturnType<typeof useCatalog> | null>(null);

export function useDirectory() {
  const state = useContext(CatalogContext);
  if (!state) throw new Error("Extensions need a catalog host.");
  return state;
}

export function useCatalogError() {
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return (error: unknown) => {
    if (active.current) toast.error(readableError(error));
  };
}

export function useCatalogChange(session: CatalogRequest) {
  const client = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (change: CatalogChange) => catalog.change(client, session, change),
    onError: useCatalogError(),
    gcTime: 0,
  });
}

export function useAction(session: CatalogRequest) {
  return useMutation({
    networkMode: "always",
    mutationFn: (invocation: CatalogInvocation) => catalog.invoke(session, invocation),
    onError: useCatalogError(),
    gcTime: 0,
  });
}
