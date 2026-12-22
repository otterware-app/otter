import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import type { MeResponse } from "@otter/contracts/relay";

const grants = S.Record(
  recordKey,
  S.Struct({
    flags: S.optional(S.Record(recordKey, S.Union([S.Boolean, S.String]))),
    entitlements: S.optional(S.Array(S.String)),
  }),
);

const read = S.decodeUnknownSync(grants);
/**
 * What `OTTER_ACCOUNT_FLAGS` (JSON: an address, or "*" for everyone, to `{ flags, entitlements }`)
 * gives this account for `/v1/me`: nothing when it's unset, unreadable or names nobody here.
 */
export function accountFlags(
  raw: string | undefined,
  email: string,
): Pick<MeResponse, "flags" | "entitlements"> {
  if (!raw) return {};
  let parsed: typeof grants.Type;
  try {
    parsed = read(JSON.parse(raw));
  } catch {
    return {};
  }
  const own = Object.entries(parsed).find(
    ([key]) => key !== "*" && key.toLowerCase() === email.toLowerCase(),
  )?.[1];
  const applying = [parsed["*"], own].filter((grant) => grant !== undefined);
  if (applying.length === 0) return {};
  const flags = Object.assign({}, ...applying.map((grant) => grant.flags ?? {})) as Record<
    string,
    boolean | string
  >;
  const entitlements = [...new Set(applying.flatMap((grant) => grant.entitlements ?? []))];
  return {
    ...(Object.keys(flags).length > 0 ? { flags } : {}),
    ...(entitlements.length > 0 ? { entitlements } : {}),
  };
}
