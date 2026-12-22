import * as S from "effect/Schema";
import { optionalNumber } from "./rows.ts";

export function normalizeOpenClawUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (/^wss?:\/\//i.test(trimmed)) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/^http/i, "ws");
  return `wss://${trimmed}`;
}

/** A setup code (`openclaw qr --setup-code-only`): base64url JSON of the address and a bootstrap token. */
const setupCode = S.Struct({
  url: S.String,
  bootstrapToken: S.String,
  expiresAtMs: optionalNumber,
});
export type OpenClawSetupCode = typeof setupCode.Type;

const decodeSetupCode = S.decodeUnknownSync(setupCode);

export function parseOpenClawSetupCode(code: string): OpenClawSetupCode | null {
  try {
    return decodeSetupCode(JSON.parse(atob(code.trim().replace(/-/g, "+").replace(/_/g, "/"))));
  } catch {
    return null;
  }
}
