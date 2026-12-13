import { findVerificationCode } from "@otter/shared/verification-code";
import {
  htmlToText,
  type MessageCardProps,
  type MailFeature,
} from "@otter/otter-web/extension-kit";
import { useMemo } from "react";

import { CodeCard } from "./code-card";

function SignInCodeCard({ summary, detail, onTrash }: MessageCardProps) {
  const code = useMemo(
    () =>
      findVerificationCode(
        summary.subject,
        detail.bodyText ?? (detail.bodyHtml ? htmlToText(detail.bodyHtml) : ""),
      ),
    [detail, summary.subject],
  );
  return code ? <CodeCard code={code} onTrash={onTrash} /> : null;
}

export default {
  id: "sign-in-codes",
  name: "Sign-in codes",
  keywords: "otp verification 2fa two factor one time password code copy",
  description: "Puts the code a verification email carries on a card, with Copy & trash.",
  messageCards: [SignInCodeCard],
} satisfies MailFeature;
