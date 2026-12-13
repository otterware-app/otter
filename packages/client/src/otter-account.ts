import { useEffect, useState } from "react";
import { OTTER_ACCOUNT_STATE_CHANNEL, type OtterAccountState } from "@otter/contracts";

import { ipc } from "./bridge.ts";
import { followState } from "./follow-state.ts";
import { setAccountFlags } from "./flags.ts";

export const otterApi = {
  getState: () => ipc("otter:getState"),
  signIn: async () => {
    const result = await ipc("otter:signIn");
    return result && "redirectTo" in result ? null : result;
  },
  cancelSignIn: () => ipc("otter:cancelSignIn"),
  signOut: () => ipc("otter:signOut"),
  listDevices: () => ipc("otter:listDevices"),
  signOutDevice: (token: string) => ipc("otter:signOutDevice", { token }),
  deleteAccount: () => ipc("otter:deleteAccount"),
};

function applyAccountFlags(state: OtterAccountState): void {
  setAccountFlags(
    state.user ? state.flags : undefined,
    state.user ? state.entitlements : undefined,
  );
}

export function followOtterAccount(
  update: (state: OtterAccountState) => void,
  onError?: (error: unknown) => void,
): () => void {
  return followState(OTTER_ACCOUNT_STATE_CHANNEL, otterApi.getState, update, (error) => {
    if (onError) onError(error);
    else console.warn("Couldn't read the Otter account", error);
  });
}

/** Keeps the account's flags and entitlements (`flags.ts`) current; each app starts it once. */
export function startAccountFlags(): () => void {
  return followOtterAccount(applyAccountFlags);
}

/** The Otter account core is signed in to, kept current; null until core says. */
export function useOtterAccount(): OtterAccountState | null {
  const [state, setState] = useState<OtterAccountState | null>(null);
  useEffect(() => followOtterAccount(setState), []);
  return state;
}
