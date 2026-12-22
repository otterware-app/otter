import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { mailEnabled } from "../visibility.ts";
import { snoozeThread, listSchedules, cancelSchedule, futureTime } from "../sync/mail-schedule.ts";
import { assertString, requiredMailbox, requiredString } from "./input.ts";

export const schedule = {
  listSchedules: () =>
    undisturbed(
      Effect.gen(function* () {
        return (yield* listSchedules()).filter((entry) => mailEnabled(entry.accountId));
      }),
    ),

  cancelSchedule: (p) =>
    Effect.flatMap(
      evaluate(() => assertString(p?.id, "id")),
      cancelSchedule,
    ),

  snoozeThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const dueAt = yield* evaluate(() => futureTime(p?.dueAt));
      yield* snoozeThread(accountId, threadId, dueAt);
    }),
} satisfies Partial<Operations<MailOperations>>;
