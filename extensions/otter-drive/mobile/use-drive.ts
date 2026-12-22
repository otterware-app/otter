import { host } from "@otter/client/host";
import { useOtterAccount } from "@otter/client/otter-account";
import {
  captureDriveSession,
  errorText,
  useRefresh,
} from "@otter/extension-otter-drive/shared/hooks";
import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useRef } from "react";

export function useDriveOwner() {
  const account = useOtterAccount();
  return account?.user ? JSON.stringify([account.user.id, account.accountDataId]) : null;
}

const placeKey = (owner: string) => `drive:place:${owner}`;

export function readDrive(owner: string | null): string {
  if (!owner) return "";
  try {
    return host().storage.get(placeKey(owner)) ?? "";
  } catch {
    return "";
  }
}

export function saveDrive(owner: string | null, id: string) {
  if (!owner) return;
  try {
    host().storage.set(placeKey(owner), id);
  } catch {
    // It opens on My Drive next time.
  }
}

/**
 * Starts a change when its action is chosen, before any prompt: a native confirmation can outlive
 * the account that presented it. The change refreshes that account after its write, but only
 * finishes on its original screen or row.
 */
export function useDriveChange(id: string | undefined) {
  const client = useQueryClient();
  const refresh = useRefresh();
  const target = useMemo(() => ({ id }), [id]);
  const active = useRef<typeof target | null>(null);
  useLayoutEffect(() => {
    active.current = target;
    return () => {
      active.current = null;
    };
  }, [target]);

  return () => {
    // Not while rendering: the session can start after the first render, and the React Compiler
    // would keep what that render read.
    const scope = {
      sameSession: captureDriveSession(client),
      sameTarget: () => !!id && active.current === target,
      refresh,
    };
    return <T>(action: Change<T>, done?: string) => runDriveChange(scope, action, done);
  };
}

type Change<T> = (current: () => boolean) => Promise<T>;
type Scope = {
  sameSession: () => boolean;
  sameTarget: () => boolean;
  refresh: () => Promise<unknown>;
};

export async function runDriveChange<T>(
  { sameSession, sameTarget, refresh }: Scope,
  action: Change<T>,
  done?: string,
) {
  const current = () => sameSession() && sameTarget();
  if (!current()) return null;
  try {
    const value = await action(current);
    if (!sameSession()) return null;
    await refresh();
    if (!current()) return null;
    if (done) host().notice({ tone: "success", title: done });
    return { value };
  } catch (error) {
    if (current()) host().notice({ tone: "error", title: errorText(error) });
    return null;
  }
}
