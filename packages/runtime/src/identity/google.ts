import * as Data from "effect/Data";
export const SIGNED_OUT_MESSAGE = "Signed out of Google. Sign in to this account again.";

/** Google's consent screen lets people untick Gmail access; every Gmail call then fails. */
export const GMAIL_ACCESS_MISSING_MESSAGE =
  "Otter isn't allowed to read this Gmail account. Sign in to it again and allow access to your mail.";

/** Google's token endpoint failed on its side; the sign-in itself is fine. */
export const GOOGLE_UNAVAILABLE_MESSAGE = "Google sign-in is having trouble right now.";

export class SignInCancelledError extends Data.TaggedError("SignInCancelledError")<{
  message: string;
}> {
  constructor() {
    super({ message: "Sign-in was cancelled." });
  }
}

/** The browser step was never finished: the user's to retry, not a failure to report. */
export class SignInTimedOutError extends Error {}
