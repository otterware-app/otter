import { forkForBackend } from "../background.ts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { backendState, captureBackend } from "../scope.ts";
import type { AccessNeed, ConnectionResource, ResourceKind } from "@otter/contracts";
import { broadcast } from "../events.ts";
import { logger } from "../logger.ts";
import { resourceEnabled, resourceFor } from "./resources.ts";
import { isSignedIn } from "./sign-in-state.ts";
import type { MailAccount } from "@otter/contracts/mail-model";
import { grantsService } from "./account-store.ts";

type Operation = AccessNeed["operation"];

const COPY: Record<Operation, Omit<AccessNeed, "operation">> = {
  listCalendars: {
    consequence: "Only your main calendar is showing",
    allow: "Allow calendar access",
  },
  saveSignature: {
    consequence: "Your signature is saved in Otter, not in Gmail",
    allow: "Allow saving to Gmail",
  },
};

const need = (operation: Operation): AccessNeed => ({ operation, ...COPY[operation] });

const refused = backendState(() => new Map<string, Set<Operation>>());
/**
 * By mailbox: how many times it signed in again this session. An answer to a request made
 * before the latest sign-in is about the old one, and is dropped.
 */
const generations = backendState(() => new Map<string, number>());
const known = backendState(() => new Map<string, number>());
const probes = backendState(
  () => new Map<string, { generation: number; fiber: Fiber.Fiber<void>; failedAt?: number }>(),
);
const RETRY_MS = 5 * 60_000;

/** Pass it to noteRefused / noteAllowed for an answer to a request made now. */
export function generationOf(accountId: string): number {
  return generations.current().get(accountId) ?? 0;
}

function current(accountId: string, generation: number): boolean {
  return generation === generationOf(accountId);
}

export function noteRefused(accountId: string, operation: Operation, generation: number): void {
  if (!current(accountId, generation)) return;
  probes.current().delete(accountId);
  known.current().set(accountId, generation);
  const ops = refused.current().get(accountId) ?? new Set<Operation>();
  if (ops.has(operation)) return;
  refused.current().set(accountId, ops.add(operation));
  broadcast("connections:changed");
}

export function noteAllowed(accountId: string, operation: Operation, generation: number): void {
  if (!current(accountId, generation)) return;
  probes.current().delete(accountId);
  known.current().set(accountId, generation);
  if (refused.current().get(accountId)?.delete(operation)) broadcast("connections:changed");
}

export function forgetRefusals(accountId: string): void {
  generations.current().set(accountId, generationOf(accountId) + 1);
  probes.current().delete(accountId);
  if (refused.current().delete(accountId)) broadcast("connections:changed");
}

/**
 * Asks the calendar whether it may list every calendar: once per sign-in, shared by whoever
 * asks while it runs; one that failed for another reason is retried after a while.
 */
const probeCalendar = Effect.fnUntraced(function* (account: MailAccount) {
  const clock = yield* Clock.Clock;
  const live = captureBackend();
  const probeList = resourceFor("calendar")?.probe;
  const generation = generationOf(account.id);
  if (!probeList || (yield* known).get(account.id) === generation) return;
  const running = (yield* probes).get(account.id);
  if (
    running?.generation === generation &&
    (running.failedAt === undefined ||
      clock.currentTimeMillisUnsafe() - running.failedAt < RETRY_MS)
  ) {
    return yield* Fiber.join(running.fiber);
  }
  const probe: { generation: number; fiber: Fiber.Fiber<void>; failedAt?: number } = {
    generation,
    fiber: yield* forkForBackend(
      probeList(account).pipe(
        Effect.match({
          onSuccess: (allowed) => {
            if (!live() || probes.current().get(account.id) !== probe) return;
            (allowed ? noteAllowed : noteRefused)(account.id, "listCalendars", generation);
          },
          onFailure: (error: unknown) => {
            if (!live() || probes.current().get(account.id) !== probe) return;
            probe.failedAt = clock.currentTimeMillisUnsafe();
            logger.info(
              "connections",
              `Couldn't check ${account.email}'s calendar: ${String(error)}`,
            );
          },
        }),
      ),
    ),
  };
  (yield* probes).set(account.id, probe);
  yield* Fiber.join(probe.fiber);
});

export function accountResources(account: MailAccount): ConnectionResource[] {
  const offered: ResourceKind[] = account.provider === "imap" ? ["mail"] : ["mail", "calendar"];
  return offered.map((kind) => {
    const needs: AccessNeed[] = [];
    if (kind === "mail" && account.signatureInGmail === false) needs.push(need("saveSignature"));
    if (kind === "calendar" && refused.current().get(account.id)?.has("listCalendars"))
      needs.push(need("listCalendars"));
    return {
      kind,
      granted: grantsService(account, kind),
      enabled: resourceEnabled(account, kind),
      needs,
    };
  });
}

export const checkCalendarAccess = Effect.fnUntraced(function* (account: MailAccount) {
  if (account.provider !== "imap" && isSignedIn(account) && resourceEnabled(account, "calendar"))
    yield* probeCalendar(account);
});
