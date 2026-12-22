import * as Context from "effect/Context";

export type Lane = "sync" | "backfill" | "prefetch";

/** The background work a request is part of. Unset, someone is waiting for it. */
export const CurrentLane = Context.Reference<Lane | undefined>("otter/CurrentLane", {
  defaultValue: () => undefined,
});

/**
 * A read the user is waiting on: the message they opened. It goes ahead of all
 * other work on the mailbox, lane or not (the phone and the web have no async
 * context, so there sync looks like the user too), and gives up when `signal`
 * aborts. `mark` notes when each step ended, for the log of a slow one.
 */
export type Opened = {
  signal: AbortSignal;
  mark(step: "queued" | "signedIn" | "answered" | "read"): void;
};

export class SyncCancelled extends Error {
  constructor(accountId: string) {
    super(`sync cancelled: ${accountId} was removed`);
  }
}

export type ErrorKind = "rateLimit" | "network" | "notFound" | "auth";
