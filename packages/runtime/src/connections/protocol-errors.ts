/** `tooLarge`: the server refused the message for its size, which only its sender can change. */
export type MailErrorKind = "auth" | "network" | "timeout" | "server" | "protocol" | "tooLarge";

export class MailProtocolError extends Error {
  constructor(
    message: string,
    readonly kind: MailErrorKind,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "MailProtocolError";
  }
}

export class NeedsPassword extends Error {
  constructor(email: string) {
    super(`Enter the password for ${email} to sync it.`);
  }
}

export const isSignInFailure = (err: unknown): boolean =>
  err instanceof NeedsPassword || (err instanceof MailProtocolError && err.kind === "auth");
