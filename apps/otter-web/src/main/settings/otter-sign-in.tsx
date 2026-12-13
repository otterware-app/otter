import { useLayoutEffect, useState } from "react";

import { readableError } from "@otter/client/errors";
import { mailApi } from "@otter/extension-mail/client/api";
import { useAddAccount } from "@otter/extension-mail/client/hooks";
import { otterApi, useOtterAccount } from "@otter/client/otter-account";
import type { OtterAccountState } from "@otter/contracts";
import { Button } from "@otter/ui/components/button";
import { toast } from "@otter/ui/components/toast";

type Provider = "otter" | "gmail" | "outlook";
type Phase = Provider | "mailbox";
type Attempt = {
  owner: OtterAccountState | null;
  provider: Provider | null;
};

function matches(owner: OtterAccountState, current: OtterAccountState) {
  return owner.user?.id === current.user?.id && owner.accountDataId === current.accountDataId;
}

export function createSignIn(
  addGmail: (email?: string) => Promise<unknown>,
  addOutlook: () => Promise<unknown>,
  changed: (phase: Phase | null) => void,
) {
  let active: Attempt | null = null;
  let generation = 0;
  async function start(provider: Provider, owner: OtterAccountState | null) {
    if (active) return;
    generation++;
    const attempt: Attempt = { provider, owner: owner?.user ? owner : null };
    active = attempt;
    changed(provider);
    let failure =
      provider === "otter"
        ? "Couldn't sign in to Otter"
        : provider === "gmail"
          ? "Couldn't add the account"
          : "Couldn't add the mailbox";
    try {
      if (provider === "outlook") await addOutlook();
      else if (provider === "gmail") await addGmail();
      else {
        const signedIn = await otterApi.signIn();
        if (active !== attempt || !signedIn?.user) return;
        // Checking existing mailboxes is local. Cancelling here must not
        // cancel a different sign-in that has since opened in another window.
        attempt.provider = null;
        attempt.owner = signedIn;
        const email = signedIn.user.email.toLowerCase();
        if (!email) return;
        const accounts = await mailApi.listAccounts();
        if (
          active !== attempt ||
          accounts.some((account) => account.email.toLowerCase() === email && !account.signedOut)
        )
          return;
        const current = await otterApi.getState();
        if (active !== attempt || !matches(signedIn, current)) return;
        failure = "Couldn't add " + email;
        attempt.provider = "gmail";
        changed("mailbox");
        await addGmail(email);
      }
    } catch (error) {
      if (active === attempt) toast.error(failure, { description: readableError(error) });
    } finally {
      if (active === attempt) {
        active = null;
        changed(null);
      }
    }
  }

  function cancel(leaving = false) {
    const cancelled = ++generation;
    const attempt = active;
    if (!attempt) return;
    active = null;
    if (!leaving) changed(null);
    if (!attempt.provider) return;
    const stop =
      attempt.provider === "otter" ? otterApi.cancelSignIn() : mailApi.cancelAddAccount();
    void stop.catch((error) => {
      if (!leaving && cancelled === generation)
        toast.error("Couldn't cancel sign-in", { description: readableError(error) });
    });
  }

  function accountChanged(state: OtterAccountState | null) {
    if (state && active?.owner && !matches(active.owner, state)) cancel();
  }

  return { start, cancel, accountChanged };
}

export function useOtterSignIn() {
  const account = useOtterAccount();
  const gmail = useAddAccount();
  const outlook = useAddAccount("outlook");
  const [pending, setPending] = useState<Phase | null>(null);
  const [flow] = useState(() =>
    createSignIn(
      (email) => gmail.mutateAsync(email),
      () => outlook.mutateAsync(undefined),
      setPending,
    ),
  );
  useLayoutEffect(() => () => flow.cancel(true), [flow]);
  useLayoutEffect(() => flow.accountChanged(account), [flow, account]);
  return {
    account,
    pending,
    start: (provider: Provider) => void flow.start(provider, account),
    cancel: () => flow.cancel(),
  };
}

export type SignIn = ReturnType<typeof useOtterSignIn>;

export function showSignIn({ account, pending }: Pick<SignIn, "account" | "pending">) {
  return pending === "otter" || pending === "mailbox" || Boolean(account && !account.user);
}

export function SignInControl({ signIn }: { signIn: SignIn }) {
  return signIn.pending ? (
    <Button size="sm" onClick={signIn.cancel}>
      Cancel sign-in
    </Button>
  ) : (
    <Button size="sm" variant="primary" onClick={() => signIn.start("otter")}>
      Sign in with Google
    </Button>
  );
}
