import { useMessage } from "@otter/client/mail/hooks";
import type { MessageSummary } from "@otter/client/mail/types";
import {
  findVerificationCode,
  mentionsVerificationCode,
} from "@otter/client/mail/verification-code";
import { useEffect, useMemo, useState } from "react";

import { decodeEntities, htmlToPlain } from "./compose-text.ts";

function mayHaveVerificationCode({ subject, snippet }: MessageSummary): boolean {
  return mentionsVerificationCode(subject) || mentionsVerificationCode(snippet);
}

const codeLifetime = 30 * 60_000;
const noCandidates: ReadonlySet<string> = new Set();

export function useVerificationCandidates(messages: MessageSummary[], enabled: boolean) {
  const [clock, setClock] = useState(Date.now);
  const candidates = useMemo(() => {
    const found = new Set<string>();
    let expires = Infinity;
    if (enabled)
      for (const message of messages) {
        const deadline = message.date + codeLifetime;
        if (deadline <= clock || !mayHaveVerificationCode(message)) continue;
        found.add(message.threadId);
        expires = Math.min(expires, deadline);
      }
    return { found, expires };
  }, [enabled, messages, clock]);
  useEffect(() => {
    const { expires } = candidates;
    if (!Number.isFinite(expires)) return;
    const delay = Math.min(2_147_483_647, Math.max(0, expires - Date.now()) + 10);
    const timer = setTimeout(() => setClock(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [candidates]);
  return candidates.found.size ? candidates.found : noCandidates;
}

export function useVerificationCode(
  accountId: string | undefined,
  message: MessageSummary | undefined,
) {
  const candidate = accountId && message && mayHaveVerificationCode(message) ? message : null;
  const preview =
    candidate && findVerificationCode(candidate.subject, decodeEntities(candidate.snippet));
  const { data } = useMessage(preview ? null : (accountId ?? null), candidate?.id ?? null);
  return (
    candidate &&
    (preview ??
      (data
        ? findVerificationCode(candidate.subject, data.bodyText || htmlToPlain(data.bodyHtml ?? ""))
        : null))
  );
}
