import { showSignIn, type SignIn } from "../settings/otter-sign-in";

export function SignInLink({ signIn }: { signIn: SignIn }) {
  const { pending, cancel } = signIn;
  if (!showSignIn(signIn) || pending === "gmail" || pending === "outlook") return null;
  return (
    <p className="text-sm text-muted-foreground">
      {pending ? (
        <>
          {pending === "mailbox"
            ? "Adding your mailbox: finish in Google. "
            : "Waiting for Google. "}
          <button type="button" className="cursor-pointer underline" onClick={cancel}>
            Cancel
          </button>
        </>
      ) : (
        <>
          Already use Otter?{" "}
          <button
            type="button"
            className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
            onClick={() => signIn.start("otter")}
          >
            Sign in
          </button>
        </>
      )}
    </p>
  );
}
