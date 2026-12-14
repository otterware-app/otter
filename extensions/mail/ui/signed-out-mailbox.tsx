import { Button } from "@otter/ui/components/button";
import { ImapPasswordForm } from "./add-mailbox";
import { mailApi } from "../client/api.ts";
import {
  signInAgain,
  signInName,
  signInProvider,
  signsInWithPassword,
} from "../client/capabilities.ts";
import { useAddAccount } from "../client/hooks.ts";
import { toast } from "@otter/ui/components/toast";
import type { MailAccount } from "../client/types.ts";

export function SignedOutMailbox({ account }: { account: MailAccount }) {
  const signIn = useAddAccount(signInProvider(account));
  if (signsInWithPassword(account)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 px-8 text-center">
        <span className="text-sm font-medium text-foreground">Not signed in on this device</span>
        <span className="text-sm text-muted-foreground">
          Enter the password for {account.email} to see its mail here.
        </span>
        <ImapPasswordForm account={account} className="items-center pt-3" />
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-8 text-center">
      <span className="text-sm font-medium text-foreground">Not signed in on this device</span>
      <span className="text-sm text-muted-foreground">
        Sign in to {account.sharedVia ?? account.email} with {signInName(account)} to see its mail
        here.
      </span>
      <div className="pt-3">
        {signIn.isPending ? (
          <Button size="sm" onClick={() => void mailApi.cancelAddAccount()}>
            Cancel sign-in
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            onClick={() =>
              void signIn.mutateAsync(signInAgain(account)).catch((err: unknown) => {
                toast.error(`Couldn't sign in to ${account.sharedVia ?? account.email}`, {
                  description: err instanceof Error ? err.message : String(err),
                });
              })
            }
          >
            Sign in with {signInName(account)}
          </Button>
        )}
      </div>
    </div>
  );
}
