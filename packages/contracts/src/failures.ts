import * as S from "effect/Schema";

const details = { message: S.String, status: S.optional(S.Int), code: S.optional(S.String) };

export class ProviderSignedOut extends S.TaggedError<ProviderSignedOut>()(
  "ProviderSignedOut",
  details,
) {}
export class ProviderOffline extends S.TaggedError<ProviderOffline>()("ProviderOffline", details) {}
export class ProviderTimedOut extends S.TaggedError<ProviderTimedOut>()(
  "ProviderTimedOut",
  details,
) {}
export class ProviderRateLimited extends S.TaggedError<ProviderRateLimited>()(
  "ProviderRateLimited",
  {
    ...details,
    retryAt: S.NullOr(S.Finite),
  },
) {}
export class ProviderRefused extends S.TaggedError<ProviderRefused>()("ProviderRefused", {
  ...details,
  retryable: S.optional(S.Boolean),
}) {}
export class ProviderNotFound extends S.TaggedError<ProviderNotFound>()(
  "ProviderNotFound",
  details,
) {}

export const ProviderFailure = S.Union([
  ProviderSignedOut,
  ProviderOffline,
  ProviderTimedOut,
  ProviderRateLimited,
  ProviderRefused,
  ProviderNotFound,
]);
export type ProviderFailure = typeof ProviderFailure.Type;
export const isProviderFailure = S.is(ProviderFailure);
export const isSignedOut = S.is(ProviderSignedOut);
export const isNotFound = S.is(ProviderNotFound);

export class AccountChanged extends S.TaggedError<AccountChanged>()("AccountChanged", {}) {
  override readonly message = "The Otter account changed.";
}
export class ExtensionUnavailable extends S.TaggedError<ExtensionUnavailable>()(
  "ExtensionUnavailable",
  { message: S.String },
) {}
/** Why an operation failed, in words an error report may carry. */
export const FailureReason = S.Literals([
  "unreadable_answer",
  "sign_in_refresh",
  "no_id_token",
  "no_session",
  "session_changed",
]);
export class OperationFailed extends S.TaggedError<OperationFailed>()("OperationFailed", {
  message: S.String,
  reason: S.optional(FailureReason),
}) {}
export class BackendStopped extends S.TaggedError<BackendStopped>()("BackendStopped", {}) {
  override readonly message = "Otter's backend has stopped.";
}
export class SignInCancelledError extends S.TaggedError<SignInCancelledError>()(
  "SignInCancelledError",
  {},
) {
  override readonly message = "Sign-in was cancelled.";
}
export class SignInTimedOutError extends S.TaggedError<SignInTimedOutError>()(
  "SignInTimedOutError",
  { message: S.String },
) {}
export class MailboxRejected extends S.TaggedError<MailboxRejected>()("MailboxRejected", {
  reason: S.Literals(["duplicate", "invalid"]),
  message: S.String,
}) {}
export function withCause<E extends Error>(error: E, cause: unknown): E {
  Object.defineProperty(error, "cause", { value: cause, configurable: true, writable: true });
  return error;
}

export const uncertainDeliveryMessage = "May have been sent. Check Sent before sending again.";
export class SendUncertain extends S.TaggedError<SendUncertain>()("SendUncertain", {
  draftId: S.optional(S.String),
}) {
  override readonly message = uncertainDeliveryMessage;
  constructor(options: { cause?: unknown; draftId?: string } = {}) {
    super({ draftId: options.draftId });
    withCause(this, options.cause);
  }
}
export class CalendarWriteUncertain extends S.TaggedError<CalendarWriteUncertain>()(
  "CalendarWriteUncertain",
  { message: S.String },
) {
  constructor({ message, cause }: { message: string; cause?: unknown }) {
    super({ message });
    withCause(this, cause);
  }
}
export class NoCalendarAccess extends S.TaggedError<NoCalendarAccess>()("NoCalendarAccess", {
  message: S.String,
}) {}
export const LocalFailure = S.Union([
  AccountChanged,
  ExtensionUnavailable,
  OperationFailed,
  BackendStopped,
]);
export const RequestFailure = S.Union([
  LocalFailure,
  ProviderFailure,
  SignInCancelledError,
  SignInTimedOutError,
  MailboxRejected,
]);
export const CalendarFailure = S.Union([RequestFailure, CalendarWriteUncertain, NoCalendarAccess]);
export const DeliveryFailure = S.Union([RequestFailure, SendUncertain]);
export type RequestFailure = typeof RequestFailure.Type;
export type DeliveryFailure = typeof DeliveryFailure.Type;
export const BackendFailure = S.Union([DeliveryFailure, CalendarWriteUncertain, NoCalendarAccess]);
export type BackendFailure = typeof BackendFailure.Type;
export const isBackendFailure = S.is(BackendFailure);

export function operationFailure(error: Error): BackendFailure {
  if (isBackendFailure(error)) return error;
  return withCause(new OperationFailed({ message: error.message }), error);
}
