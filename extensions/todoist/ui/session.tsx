import { useOtterAccount } from "@otter/client/otter-account";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { todoistApiFor } from "./api";

const Session = createContext<ReturnType<typeof todoistApiFor> | null>(null);

export function TodoistSession({ children }: { children: ReactNode }) {
  const account = useOtterAccount();
  const owner = account?.accountDataId ?? null;
  const api = useMemo(() => todoistApiFor(owner), [owner]);
  if (!account) return null;
  return (
    <Session.Provider key={JSON.stringify([owner, account.user?.id])} value={api}>
      {children}
    </Session.Provider>
  );
}

export function useTodoistApi() {
  const api = useContext(Session);
  if (!api) throw new Error("Todoist needs an account session.");
  return api;
}
