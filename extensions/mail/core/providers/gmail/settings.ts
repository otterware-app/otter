import { GMAIL_SETTINGS_PERMISSION } from "@otter/contracts";
import { GmailApiError } from "./errors.ts";
import { gmailFetch } from "./request.ts";

type SendAs = {
  sendAsEmail: string;
  isPrimary?: boolean;
  signature?: string;
  verificationStatus?: "accepted" | "pending";
};

async function listSendAs(accountId: string): Promise<SendAs[]> {
  const { sendAs = [] } = await gmailFetch<{ sendAs?: SendAs[] }>(accountId, "/settings/sendAs");
  return sendAs;
}

export async function getSendAs(accountId: string, email: string): Promise<string[]> {
  return (await listSendAs(accountId))
    .filter((s) => s.sendAsEmail.toLowerCase() !== email.toLowerCase())
    .filter((s) => s.verificationStatus !== "pending")
    .map((s) => s.sendAsEmail);
}

export async function getSignature(accountId: string, email: string): Promise<string> {
  const sendAs = await listSendAs(accountId);
  const own =
    sendAs.find((s) => s.sendAsEmail.toLowerCase() === email.toLowerCase()) ??
    sendAs.find((s) => s.isPrimary);
  return own?.signature ?? "";
}

export async function setSignature(
  accountId: string,
  email: string,
  html: string,
): Promise<string> {
  try {
    const saved = await gmailFetch<SendAs>(
      accountId,
      `/settings/sendAs/${encodeURIComponent(email)}`,
      {
        method: "PATCH",
        body: { signature: html },
      },
    );
    return saved.signature ?? "";
  } catch (error) {
    if (
      error instanceof GmailApiError &&
      error.status === 403 &&
      !error.rateLimited &&
      /insufficient|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(error.body)
    ) {
      throw new Error(GMAIL_SETTINGS_PERMISSION, { cause: error });
    }
    throw error;
  }
}
