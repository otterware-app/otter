import * as Effect from "effect/Effect";
import { attempt, evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { mailEnabled } from "../visibility.ts";
import { snoozeThread, listSchedules, cancelSchedule, futureTime } from "../sync/mail-schedule.ts";
import { assertMailbox, assertString } from "./input.ts";

export const schedule = {
  listSchedules: () =>
    evaluate(() => listSchedules().filter((entry) => mailEnabled(entry.accountId))),

  cancelSchedule: (p) =>
    Effect.flatMap(
      evaluate(() => assertString(p?.id, "id")),
      cancelSchedule,
    ),

  snoozeThread: (p) =>
    attempt(() =>
      snoozeThread(
        assertMailbox(p?.accountId),
        assertString(p?.threadId, "threadId"),
        futureTime(p?.dueAt),
      ),
    ),
} satisfies Partial<Operations<MailOperations>>;
