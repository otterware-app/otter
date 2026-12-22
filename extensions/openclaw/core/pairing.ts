import { z } from "zod";
export function normalizeOpenClawUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (/^wss?:\/\//i.test(trimmed)) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/^http/i, "ws");
  return `wss://${trimmed}`;
}

/** A setup code (`openclaw qr --setup-code-only`): base64url JSON of the address and a bootstrap token. */
const setupCode = z.object({
  url: z.string(),
  bootstrapToken: z.string(),
  expiresAtMs: z.number().optional().catch(undefined),
});
export type OpenClawSetupCode = z.infer<typeof setupCode>;
export function parseOpenClawSetupCode(code: string): OpenClawSetupCode | null {
  try {
    return setupCode.parse(JSON.parse(atob(code.trim().replace(/-/g, "+").replace(/_/g, "/"))));
  } catch {
    return null;
  }
}
