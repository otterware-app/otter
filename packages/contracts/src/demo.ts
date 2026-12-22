/**
 * The demo mailboxes `pnpm dev:demo` and `pnpm dev:desktop:demo` open with
 * (docs/development.md): real mailboxes for development, never the user's own.
 * One variable, OTTER_DEMO_MAILBOXES, holds them as a JSON list in the
 * main checkout's ignored `.env.local`; the dev runner adds the local IMAP
 * server's (`pnpm imap-server`) and hands the list to the app, which adds the
 * ones it doesn't have yet. Development runs only: never in a build.
 */

import { emailAddress } from "./formats.ts";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
export const DEMO_MAILBOXES_ENV = "OTTER_DEMO_MAILBOXES";

const server = S.Struct({
  host: S.NonEmptyString,
  port: S.Int.check(S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(65535)),
  security: S.Literals(["tls", "starttls"]),
});

export const demoGmailMailbox = S.Struct({
  provider: S.Literal("gmail"),
  email: emailAddress,
  password: S.optional(S.String),
  refreshTokens: S.Struct({
    desktop: S.optional(S.NonEmptyString),
    web: S.optional(S.NonEmptyString),
  }).pipe(S.withDecodingDefault(Effect.succeed({}))),
});

export const demoOutlookMailbox = S.Struct({
  provider: S.Literal("outlook"),
  email: emailAddress,
  password: S.optional(S.String),
  refreshTokens: S.Struct({
    desktop: S.optional(S.NonEmptyString),
    web: S.optional(S.NonEmptyString),
  }).pipe(S.withDecodingDefault(Effect.succeed({}))),
});

export const demoImapMailbox = S.Struct({
  provider: S.Literal("imap"),
  email: emailAddress,
  password: S.NonEmptyString,
  username: S.optional(S.NonEmptyString),
  imap: server,
  smtp: server,
});

export const demoMailboxes = S.mutable(
  S.Array(S.Union([demoGmailMailbox, demoOutlookMailbox, demoImapMailbox])),
);

export type DemoGmailMailbox = typeof demoGmailMailbox.Type;
export type DemoOutlookMailbox = typeof demoOutlookMailbox.Type;
export type DemoImapMailbox = typeof demoImapMailbox.Type;
export type DemoMailbox = DemoGmailMailbox | DemoOutlookMailbox | DemoImapMailbox;
const readDemoMailboxes = S.decodeUnknownResult(demoMailboxes);

export function parseDemoMailboxes(json: string): DemoMailbox[] {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (err) {
    throw new Error(`${DEMO_MAILBOXES_ENV} isn't JSON: ${String(err)}`, { cause: err });
  }
  const result = readDemoMailboxes(value);
  if (result._tag === "Failure") {
    throw new Error(`${DEMO_MAILBOXES_ENV} is invalid:\n${result.failure.message}`);
  }
  return result.success;
}

/**
 * The local gateways a demo run started with `--agents` (`pnpm agents-server`): the dev runner
 * hands the app where they are, and it connects to them. Development runs only, like the mailboxes.
 */
export const DEMO_AGENTS_ENV = "OTTER_DEMO_AGENTS";

export const demoAgents = S.Struct({
  openclaw: S.optional(S.Struct({ url: S.NonEmptyString, token: S.NonEmptyString })),
  hermes: S.optional(S.Struct({ baseUrl: S.NonEmptyString, apiKey: S.NonEmptyString })),
});

export type DemoAgents = typeof demoAgents.Type;
