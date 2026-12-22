import * as Effect from "effect/Effect";
import { SignatureNotAllowed } from "../provider.ts";
import * as answers from "./answers.ts";
import type { GmailApiError } from "./errors.ts";
import { askGmail } from "./request.ts";

const listSendAs = (accountId: string) =>
  askGmail(answers.readSendAsList, accountId, "/settings/sendAs").pipe(
    Effect.map(({ sendAs = [] }) => sendAs),
  );

export const getSendAs = (accountId: string, email: string) =>
  listSendAs(accountId).pipe(
    Effect.map((all) =>
      all
        .filter((s) => s.sendAsEmail.toLowerCase() !== email.toLowerCase())
        .filter((s) => s.verificationStatus !== "pending")
        .map((s) => s.sendAsEmail),
    ),
  );

export const getSignature = (accountId: string, email: string) =>
  listSendAs(accountId).pipe(
    Effect.map((all) => {
      const own =
        all.find((s) => s.sendAsEmail.toLowerCase() === email.toLowerCase()) ??
        all.find((s) => s.isPrimary);
      return own?.signature ?? "";
    }),
  );

const refusesSettings = (error: GmailApiError) =>
  error.status === 403 &&
  !error.rateLimited &&
  /insufficient|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(error.body);

export const setSignature = (
  accountId: string,
  email: string,
  html: string,
): Effect.Effect<string, Error | SignatureNotAllowed> =>
  askGmail(answers.readSendAs, accountId, `/settings/sendAs/${encodeURIComponent(email)}`, {
    method: "PATCH",
    body: { signature: html },
  }).pipe(
    Effect.map((saved) => saved.signature ?? ""),
    Effect.catchTag("GmailApiError", (error) =>
      Effect.fail(refusesSettings(error) ? new SignatureNotAllowed({ cause: error }) : error),
    ),
  );
