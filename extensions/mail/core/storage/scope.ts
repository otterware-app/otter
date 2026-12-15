import type { CombinedRule } from "@otter/contracts/mail-model";

export const notInBins = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM message_labels mlx WHERE mlx.accountId = ${alias}.accountId AND mlx.messageId = ${alias}.id AND mlx.labelId IN ('SPAM', 'TRASH'))`;

export const NOT_SPAM_TRASH = notInBins("m");

/** Lower-cased; `sendAs` is the parent's whole Send from list. */
export type AliasScope = { address: string; sendAs: string[] };

/** A parent's own mail: without what its alias mailboxes (`aliases`, lower-cased) have. */
export type RestScope = { aliases: string[]; sendAs: string[] };

export type MailboxScope = AliasScope | RestScope;

const inSet = (column: string) => `instr(COALESCE(${column}, ''), '<' || ? || '>') > 0`;

const SENT_BY = "lower(m.fromEmail) = ?";

/**
 * A copy delivered to any of the parent's other addresses (iCloud's Original-Recipient,
 * Postfix's X-Original-To) is for the aliases named there only. Otherwise, delivered to the
 * mailbox's own address or with no delivery headers, To and Cc decide.
 */
function receivedBy({ address, sendAs }: AliasScope): { clause: string; params: string[] } {
  const named = sendAs.length > 0 ? sendAs.map(() => inSet("m.deliveredTo")).join(" OR ") : "0";
  return {
    clause: `(CASE WHEN ${named} THEN ${inSet("m.deliveredTo")} ELSE ${inSet("m.recipients")} END)`,
    params: [...sendAs, address, address],
  };
}

export function aliasWhere(
  labelId: string | undefined,
  alias: AliasScope,
): { clause: string; params: string[] } {
  const received = receivedBy(alias);
  if (labelId === "INBOX" || labelId === "SPAM") return received;
  if (labelId === "SENT" || labelId === "DRAFT") {
    return { clause: SENT_BY, params: [alias.address] };
  }
  return {
    clause: `(${received.clause} OR ${SENT_BY})`,
    params: [...received.params, alias.address],
  };
}

export function anyAliasWhere(
  labelId: string | undefined,
  { aliases, sendAs }: RestScope,
): { clause: string; params: string[] } {
  const each = aliases.map((address) => aliasWhere(labelId, { address, sendAs }));
  return {
    clause: `(${each.map((e) => e.clause).join(" OR ") || "0"})`,
    params: each.flatMap((e) => e.params),
  };
}

export function scopeWhere(
  labelId: string | undefined,
  scope: MailboxScope,
): { clause: string; params: string[] } {
  if ("address" in scope) return aliasWhere(labelId, scope);
  const theirs = anyAliasWhere(labelId, scope);
  return { clause: `NOT ${theirs.clause}`, params: theirs.params };
}

export const HAS_LABEL =
  "EXISTS (SELECT 1 FROM message_labels ml WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = ?)";

/** A combined list's rule, an alias mailbox's with what tells its mail apart. */
export type ScopedRule = CombinedRule & { scope?: AliasScope };

export function rulesWhere(rules: ScopedRule[]): { clause: string; params: string[] } {
  const parts: string[] = [];
  const params: string[] = [];
  for (const rule of rules) {
    const sub: string[] = ["m.accountId = ?"];
    params.push(rule.accountId);
    if (rule.scope) {
      const own = aliasWhere(rule.allOf[0], rule.scope);
      sub.push(own.clause);
      params.push(...own.params);
    }
    for (const labelId of rule.allOf) {
      sub.push(HAS_LABEL);
      params.push(labelId);
    }
    // Gmail semantics: spam/trash only surface when a rule asks for them.
    if (!rule.allOf.includes("SPAM") && !rule.allOf.includes("TRASH")) {
      sub.push(NOT_SPAM_TRASH);
    }
    if (rule.noneOf.length > 0) {
      sub.push(
        `NOT EXISTS (SELECT 1 FROM message_labels ml WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId IN (${rule.noneOf.map(() => "?").join(", ")}))`,
      );
      params.push(...rule.noneOf);
    }
    parts.push(`(${sub.join(" AND ")})`);
  }
  return { clause: parts.join(" OR "), params };
}
