import { captureMailbox } from "@otter/runtime/connections/account-store";
import { mailEnabled, turnedOffMailboxes } from "../visibility.ts";
import { background } from "@otter/runtime/background";
import * as Effect from "effect/Effect";
import { readFor, mailActivity } from "../activity.ts";
import { evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import * as mailStore from "../storage/mail-store.ts";
import { pageWithLiveFill, reconcileUnread } from "../sync/live-paging.ts";
import * as mailSync from "../sync/mail-sync.ts";
import { aliasScope, resolveMailbox, restScope } from "../accounts/alias-mailboxes.ts";
import { ALL_MAIL_LABEL_ID } from "@otter/contracts/mail-model";
import type { ScopedRule } from "../storage/mail-store.ts";
import { asNumber, asString, asStringArray, requiredMailbox } from "./input.ts";

const LOCAL_PAGE_SIZE = 50;

/** A combined list's rules, each alias mailbox's with what tells its mail apart. */
const parseRules = Effect.fn("Mail.parseRules")(function* (raw: unknown) {
  if (!Array.isArray(raw)) return [];
  const rules: ScopedRule[] = [];
  for (const item of raw) {
    const accountId = asString(item?.accountId);
    if (!accountId || !mailEnabled(accountId)) continue;
    const alias = asString(item.alias)?.toLowerCase();
    rules.push({
      accountId,
      allOf: asStringArray(item.allOf) ?? [],
      noneOf: asStringArray(item.noneOf) ?? [],
      ...(alias ? { alias, scope: yield* aliasScope(accountId, alias) } : {}),
    });
  }
  return rules.filter((r) => mailEnabled(r.accountId));
});

export const inbox = {
  listMessages: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailActivity(accountId);
      const labelIds = asStringArray(p?.labelIds);
      const aliasId = asString(p?.alias);
      const scope = aliasId ? yield* aliasScope(accountId, aliasId) : yield* restScope(accountId);
      yield* evaluate(owner.assertActive);
      const pageToken = asString(p?.pageToken);
      const maxResults = asNumber(p?.maxResults) ?? LOCAL_PAGE_SIZE;

      const labelId = labelIds?.[0] ?? "INBOX";
      const offset = pageToken ? Number.parseInt(pageToken, 10) || 0 : 0;

      if (offset === 0) reconcileUnread(accountId, labelId);

      mailSync.syncAccount(accountId);

      const liveLabelId = labelId === ALL_MAIL_LABEL_ID ? null : labelId;
      const page = yield* pageWithLiveFill([{ accountId, labelId: liveLabelId }], maxResults, () =>
        readFor(owner, mailStore.getThreadsPage(accountId, labelId, offset, maxResults, scope)),
      );
      return {
        messages: page.messages,
        // Continue after the rows actually returned: short pages grow as the
        // cache fills, and a fixed stride would skip what arrived in between.
        nextPageToken: page.more ? String(offset + page.messages.length) : undefined,
      };
    }),

  searchMessages: (p) =>
    Effect.gen(function* () {
      const q = asString(p?.q) ?? "";
      const mailbox = asString(p?.accountId);
      const owner = captureMailbox(mailbox);
      const { accountId, scope } = mailbox
        ? yield* resolveMailbox(mailbox)
        : { accountId: null, scope: undefined };
      const labelId = asString(p?.labelId);
      const rules = p?.rules === undefined ? undefined : yield* parseRules(p.rules);
      const pageToken = asString(p?.pageToken);
      const maxResults = asNumber(p?.maxResults) ?? LOCAL_PAGE_SIZE;
      const offset = pageToken ? Number.parseInt(pageToken, 10) || 0 : 0;

      if (accountId) yield* requiredMailbox(accountId);
      const page = yield* readFor(
        owner,
        mailStore.searchMessages(q, accountId, offset, maxResults, {
          excludeAccounts: accountId ? undefined : [...turnedOffMailboxes()],
          labelId,
          mailbox: scope,
          rules,
          unread: p?.unread === true || undefined,
          starred: p?.starred === true || undefined,
          important: p?.important === true || undefined,
          hasAttachments: p?.hasAttachments === true || undefined,
          withinDays: asNumber(p?.withinDays),
        }),
      );
      return {
        messages: page.messages,
        nextPageToken: page.hasMore ? String(offset + maxResults) : undefined,
      };
    }),

  listCombinedMessages: (p) =>
    Effect.gen(function* () {
      const owner = captureMailbox();
      const rules = yield* parseRules(p?.rules);
      const pageToken = asString(p?.pageToken);
      const maxResults = asNumber(p?.maxResults) ?? LOCAL_PAGE_SIZE;
      const offset = pageToken ? Number.parseInt(pageToken, 10) || 0 : 0;

      yield* background("Mail.syncAll", mailSync.syncAllAccounts());

      const sources = rules.map((r) => ({ accountId: r.accountId, labelId: r.allOf[0] ?? null }));
      const page = yield* pageWithLiveFill(sources, maxResults, () =>
        readFor(owner, mailStore.getCombinedThreadsByRules(rules, offset, maxResults)),
      );
      return {
        messages: page.messages,
        nextPageToken: page.more ? String(offset + page.messages.length) : undefined,
      };
    }),

  countCombinedMessages: (p) =>
    Effect.gen(function* () {
      const owner = captureMailbox();
      return yield* readFor(owner, mailStore.countCombinedByRules(yield* parseRules(p?.rules)));
    }),
} satisfies Partial<Operations<MailOperations>>;
