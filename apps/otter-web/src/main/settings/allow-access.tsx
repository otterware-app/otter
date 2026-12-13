import { useQueryClient } from "@tanstack/react-query";
import { useConnectionSignIn } from "@otter/client/connections";
import { toast } from "@otter/ui/components/toast";
import type { MailAccount } from "@otter/contracts/mail-model";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";

export function AllowAccessButton({
  account,
  label,
  className,
}: {
  account: MailAccount;
  label: string;
  className?: string;
}) {
  const qc = useQueryClient();
  const signIn = useConnectionSignIn();
  const provider = account.provider === "outlook" ? "Microsoft" : "Google";
  const allow = () => {
    void signIn.mutateAsync({ account }).then(
      (signedIn) => {
        void qc.invalidateQueries({ queryKey: ["calendar"] });
        // Google and Microsoft let you pick another account than the one hinted: that one gets added instead.
        if (signedIn && signedIn.label.toLowerCase() !== account.email.toLowerCase()) {
          toast.error(`You signed in to ${signedIn.label}`, {
            description: `To allow access for ${account.email}, choose that account at ${provider}.`,
          });
        }
      },
      (err: unknown) =>
        toast.error(`Couldn't get permission for ${account.email}`, {
          description: err instanceof Error ? err.message : String(err),
        }),
    );
  };
  return (
    <Button
      size="sm"
      disabled={signIn.isPending}
      onClick={allow}
      className={cn("no-drag shrink-0", className)}
    >
      {signIn.isPending ? "Waiting for sign-in…" : label}
    </Button>
  );
}
