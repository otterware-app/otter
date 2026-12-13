import { useEffect, useState } from "react";
import { OTTER_ACCOUNT_STATE_CHANNEL, type OtterAccountState } from "@otter/contracts";

import { ipc, listen } from "./bridge.ts";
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

/** An event can overtake the initial read, even when the new state is signed out. */
export function followOtterAccount(update: (state: OtterAccountState) => void): () => void {
  let pending = true;
  const off = listen(OTTER_ACCOUNT_STATE_CHANNEL, (state) => {
    pending = false;
    update(state);
  });
  void otterApi.getState().then(
    (state) => {
      if (pending) update(state);
    },
    (err) => {
      if (pending) console.warn("Couldn't read the Otter account", err);
    },
  );
  return () => {
    pending = false;
    off();
  };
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
