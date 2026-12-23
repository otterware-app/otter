import { HttpBody, HttpClient } from "effect/http";
import { httpClient, httpCause } from "@otter/runtime/http";
import { providerFailure } from "@otter/runtime/connections/provider-failure";
import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { assertMailboxActive, getAccount } from "@otter/runtime/connections/account-store";
import { providerFor } from "./providers/index.ts";
import {
  mailboxSession,
  mailboxState,
  type MailboxSession,
} from "@otter/runtime/connections/session";
import * as store from "./storage/mail-store.ts";
import { buildMime, formatAddress } from "./outgoing.ts";

export type UnsubscribeInfo = {
  method: "oneClick" | "mailto" | "web";
  target: string;
};

type Parsed = { https?: string; mailto?: string; oneClick: boolean };

const MAX_CACHED_HEADERS = 1_000;
const headers = mailboxState(() => new Map<string, Parsed | null>());

function parse(header: string, oneClick: boolean): Parsed | null {
  const links = [...header.matchAll(/<([^>]+)>/g)].map((m) => m[1].trim());
  const https = links.find((l) => /^https:\/\//i.test(l));
  const mailto = links.find((l) => /^mailto:/i.test(l));
  return https || mailto ? { https, mailto, oneClick: oneClick && Boolean(https) } : null;
}

const lookup = Effect.fnUntraced(function* (owner: MailboxSession, messageId: string) {
  const { accountId } = owner;
  yield* evaluate(() => assertMailboxActive(accountId));
  const cache = headers(owner);
  if (cache.has(messageId)) return cache.get(messageId)!;
  const { listUnsubscribe, oneClick } = yield* (yield* evaluate(() =>
    providerFor(accountId),
  )).getUnsubscribeHeaders(accountId, messageId);
  yield* evaluate(owner.assertActive);
  const parsed = listUnsubscribe ? parse(listUnsubscribe, oneClick) : null;
  cache.set(messageId, parsed);
  if (cache.size > MAX_CACHED_HEADERS) cache.delete(cache.keys().next().value!);
  return parsed;
});

function describe(p: Parsed): UnsubscribeInfo {
  if (p.oneClick && p.https) return { method: "oneClick", target: new URL(p.https).hostname };
  if (p.mailto)
    return { method: "mailto", target: p.mailto.replace(/^mailto:/i, "").split("?")[0] };
  return { method: "web", target: new URL(p.https!).hostname };
}

export const getUnsubscribe = Effect.fnUntraced(function* (accountId: string, messageId: string) {
  const owner = mailboxSession(accountId);
  const parsed = yield* lookup(owner, messageId);
  yield* evaluate(owner.assertActive);
  return parsed ? yield* evaluate(() => describe(parsed)) : null;
});

export function unsubscribeEmail(
  mailto: string,
  from: string,
): { to: string; subject: string; body: string; raw: string } {
  const url = new URL(mailto);
  const to = decodeURIComponent(url.pathname).trim();
  const subject = url.searchParams.get("subject") ?? "unsubscribe";
  const body = url.searchParams.get("body") ?? "unsubscribe";
  if (!/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/.test(to)) {
    throw new Error("This message's unsubscribe address isn't one address.");
  }
  if (/[\r\n]/.test(subject)) throw new Error("This message's unsubscribe link is malformed.");
  const raw = buildMime({ from, to, subject, body });
  return { to, subject, body, raw };
}

const sendUnsubscribeEmail = Effect.fnUntraced(function* (owner: MailboxSession, mailto: string) {
  const { accountId } = owner;
  const account = yield* getAccount(accountId);
  yield* evaluate(owner.assertActive);
  if (!account) return yield* Effect.fail(new Error("This mailbox no longer exists."));
  const { raw } = yield* evaluate(() =>
    unsubscribeEmail(mailto, formatAddress(account.name ?? "", account.email)),
  );
  yield* (yield* evaluate(() => providerFor(accountId))).sendRaw(accountId, raw);
});

const askOneClick = Effect.fnUntraced(
  function* (url: string) {
    const client = HttpClient.withScope(yield* httpClient);
    return yield* client
      .post(url, {
        body: HttpBody.raw("List-Unsubscribe=One-Click", {
          contentType: "application/x-www-form-urlencoded",
        }),
      })
      .pipe(Effect.mapError(httpCause));
  },
  Effect.scoped,
  Effect.timeout(15_000),
  Effect.mapError(providerFailure),
  Effect.uninterruptible,
);

export const unsubscribe = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
): Effect.fn.Return<{ done: true } | { openUrl: string }, Error> {
  const owner = mailboxSession(accountId);
  const parsed = yield* lookup(owner, messageId);
  yield* evaluate(owner.assertActive);
  if (!parsed) return yield* Effect.fail(new Error("This message has no unsubscribe link."));
  if (parsed.oneClick && parsed.https) {
    const host = new URL(parsed.https).hostname;
    const response = yield* askOneClick(parsed.https);
    yield* evaluate(owner.assertActive);
    if (response.status >= 200 && response.status < 300) {
      logger.info("unsubscribe", "one-click", { host });
      yield* remember(owner, messageId);
      return { done: true };
    }
    logger.info("unsubscribe", "one-click refused", { status: response.status });
  }
  if (parsed.mailto) {
    yield* sendUnsubscribeEmail(owner, parsed.mailto);
    yield* evaluate(owner.assertActive);
    logger.info("unsubscribe", "mailto");
    yield* remember(owner, messageId);
    return { done: true };
  }
  return { openUrl: parsed.https! };
});

const remember = Effect.fnUntraced(function* (owner: MailboxSession, messageId: string) {
  yield* evaluate(owner.assertActive);
  const { accountId } = owner;
  const detail = yield* store.getMessageDetail(accountId, messageId);
  if (detail?.fromEmail)
    yield* store.setKv(`unsubscribed:${accountId}:${detail.fromEmail.toLowerCase()}`, "1");
}, undisturbed);

export const isUnsubscribed = Effect.fnUntraced(function* (accountId: string, fromEmail: string) {
  return (yield* store.getKv(`unsubscribed:${accountId}:${fromEmail.toLowerCase()}`)) === "1";
});
